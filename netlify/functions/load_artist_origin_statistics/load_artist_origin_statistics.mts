import 'dotenv/config'
import { Context } from '@netlify/functions'
import { corsHeaders } from '../../../src/commons';
import { getDatabase, loadDB, resolveUserName } from '../../../src/db-commons';

const mongoClient = loadDB();

export default async (request: Request, context: Context) => {
  try {
    const userParam = context.url.searchParams.get('user')?.trim();
    const year = context.url.searchParams.get('year');
    const limit = context.url.searchParams.get('limit');
    if (!userParam) {
      throw new Error('User param not defined');
    }

    const database = await getDatabase(await mongoClient);
    const user = await resolveUserName(database, userParam);
    const collection = database.collection('scrobbles');

    const startDate = new Date(`${year}-01-01T00:00:00Z`).getTime() / 1000;
    const endDate = new Date(`${year}-12-31T23:59:59Z`).getTime() / 1000;

    const pipeline = [
      {
        $match: {
          user: user,
          artistCountry: { $ne: "Unknown" },
          ...(year && {
            $expr: {
              $and: [
                { $gte: [{ $toLong: "$date.uts" }, startDate] },
                { $lt: [{ $toLong: "$date.uts" }, endDate] }
              ]
            }
          })
        }
      },
      {
        $addFields: {
          year: {
            $dateToString: { format: "%Y", date: { $toDate: { $multiply: [{ $toLong: "$date.uts" }, 1000] } } }
          }
        }
      },
      ...(year ? [
        {
          $group: {
            _id: "$artistCountry",
            count: { $sum: 1 }
          }
        },
        {
          $sort: { count: -1 }
        },
        {
          $limit: limit ? limit : 6,
        }
      ] : [
        {
          $group: {
            _id: { year: "$year", artistCountry: "$artistCountry" },
            count: { $sum: 1 }
          }
        },
        {
          $sort: { "_id.year": 1, "_id.artistCountry": 1 }
        },
        {
          $group: {
            _id: "$_id.year",
            total: { $sum: "$count" },
            countries: {
              $push: {
                artistCountry: "$_id.artistCountry",
                count: "$count"
              }
            }
          }
        },
        {
          $unwind: "$countries"
        },
        {
          $addFields: {
            "countries.percentage": {
              $multiply: [
                { $divide: ["$countries.count", "$total"] },
                100
              ]
            }
          }
        },
        {
          $group: {
            _id: "$_id",
            total: { $first: "$total" },
            countries: { $push: "$countries" }
          }
        },
        {
          $sort: { _id: 1 }
        }
      ])
    ];

    const result = await collection.aggregate(pipeline).toArray();

    if (result.length && !year) {
      // A country in the top 6 of any year is shown in all of them, otherwise the chart has it as 0 in the other years
      const mainCountries = new Set<string>();
      result.forEach((year) => {
        year.countries.sort((a, b) => b.count - a.count);
        year.countries.slice(0, 6).forEach((country) => mainCountries.add(country.artistCountry));
      });
      result.forEach((year) => {
        const others = year.countries.filter((country) => !mainCountries.has(country.artistCountry));
        year.countries = year.countries.filter((country) => mainCountries.has(country.artistCountry));
        if (others.length) {
          year.countries.push({
            artistCountry: 'Others',
            count: others.reduce((acc, cur) => acc + cur.count, 0),
            percentage: others.reduce((acc, cur) => acc + cur.percentage, 0)
          });
        }
      });
    }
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
