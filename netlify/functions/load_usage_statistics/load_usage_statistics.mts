import 'dotenv/config'
import { Context } from '@netlify/functions'
import { corsHeaders } from '../../../src/commons';
import { getDatabase, loadDB, resolveUserName } from '../../../src/db-commons';

const mongoClient = loadDB();

const DAY = 24 * 60 * 60 * 1000;

const isValidTimezone = (timezone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
};

// Days of the year so far, or the whole year when it is over
const getDaysOfYear = (year: number, timezone: string): number => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const end = Math.min(Date.parse(`${today}T00:00:00Z`), Date.UTC(year, 11, 31));
  return Math.round((end - Date.UTC(year, 0, 1)) / DAY) + 1;
};

export default async (request: Request, context: Context) => {
  try {
    const userParam = context.url.searchParams.get('user')?.trim();
    const year = context.url.searchParams.get('year');
    const timezoneParam = context.url.searchParams.get('timezone');
    if (!userParam) {
      throw new Error('User param not defined');
    }
    if (!year) {
      throw new Error('Year param not defined');
    }
    const timezone = timezoneParam && isValidTimezone(timezoneParam) ? timezoneParam : 'UTC';

    const database = await getDatabase(await mongoClient);
    const user = await resolveUserName(database, userParam);
    const collection = database.collection('scrobbles');

    const startDate = (new Date(`${year}-01-01T00:00:00Z`).getTime() / 1000).toString();
    const endDate = (new Date(`${year}-12-31T23:59:59Z`).getTime() / 1000).toString();

    const [[usage], [artists]] = await Promise.all([
      collection.aggregate([
        { $match: { user, 'date.uts': { $gte: startDate, $lte: endDate } } },
        {
          $project: {
            albumYear: 1,
            listenedAt: { $toDate: { $multiply: [{ $toLong: '$date.uts' }, 1000] } }
          }
        },
        {
          $facet: {
            total: [{ $count: 'count' }],
            // weekday goes from 1 (Monday) to 7 (Sunday)
            heatmap: [
              {
                $group: {
                  _id: {
                    weekday: { $isoDayOfWeek: { date: '$listenedAt', timezone } },
                    hour: { $hour: { date: '$listenedAt', timezone } }
                  },
                  count: { $sum: 1 }
                }
              },
              { $project: { _id: 0, weekday: '$_id.weekday', hour: '$_id.hour', count: 1 } },
              { $sort: { weekday: 1, hour: 1 } }
            ],
            days: [
              { $group: { _id: { $dateToString: { date: '$listenedAt', format: '%Y-%m-%d', timezone } } } },
              { $match: { _id: { $regex: `^${parseInt(year)}-` } } },
              { $count: 'count' }
            ],
            // Age of the album in the year it was listened to: one from 2015 is 2 years old in 2017 and 11 in 2026
            age: [
              { $match: { albumYear: { $type: 'number' } } },
              {
                $group: {
                  _id: null,
                  average: { $avg: { $max: [0, { $subtract: [parseInt(year), '$albumYear'] }] } },
                  count: { $sum: 1 }
                }
              }
            ]
          }
        }
      ]).toArray(),
      collection.aggregate([
        { $match: { user, 'date.uts': { $lte: endDate } } },
        { $group: { _id: '$artist.#text', first: { $min: '$date.uts' }, last: { $max: '$date.uts' } } },
        {
          $group: {
            _id: null,
            total: { $sum: { $cond: [{ $gte: ['$last', startDate] }, 1, 0] } },
            new: { $sum: { $cond: [{ $gte: ['$first', startDate] }, 1, 0] } },
            previous: { $sum: { $cond: [{ $lt: ['$first', startDate] }, 1, 0] } }
          }
        }
      ]).toArray()
    ]);

    const result = {
      scrobbles: usage.total[0]?.count ?? 0,
      daysWithMusic: usage.days[0]?.count ?? 0,
      daysOfYear: getDaysOfYear(parseInt(year), timezone),
      artists: artists?.total ?? 0,
      // On the first year with data every artist would be new
      newArtists: artists?.previous ? artists.new : null,
      averageAge: usage.age[0]?.average ?? null,
      scrobblesWithAge: usage.age[0]?.count ?? 0,
      heatmap: usage.heatmap,
    };

    return new Response(JSON.stringify(result), {
      headers: {
        'Content-Type': 'application/json',
        ...corsHeaders
      }
    });
  } catch (error) {
    return new Response(error.toString(), {
      status: 500,
    })
  }
}
