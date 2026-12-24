import 'dotenv/config'
import type { Config } from "@netlify/functions"
import { MongoError } from 'mongodb';
import { getDatabase, loadDB } from '../../../src/db-commons';
import { Track } from '../../../src/common-types';
import { getAlbumYear, getArtistCountryAndTags, transformArray } from '../../../src/commons';

const mongoClient = loadDB();

export default async (req: Request) => {
  try {
    const database = await getDatabase(await mongoClient);
    const collection = database.collection('user');
    const users = await collection.find({}).toArray();
    for (const user of users) {
      console.log('Processing user:', user.name);

      const collection = database.collection('scrobbles');

      const latestTrack = await collection.findOne(
        { user: user.name }, // Replace with the specific user if needed
        { sort: { 'date.uts': -1 } } // Sort by date.uts in descending order
      );

      let latestTimestamp = '&from=1737206501';
      if (latestTrack && latestTrack.date.uts) {
        latestTimestamp = '&from=' + (parseInt(latestTrack.date.uts) + 1);
      }

      console.log('Latest timestamp:', latestTimestamp);

      const response = await fetch(`http://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&api_key=${process.env.LASTFM_API_KEY}&user=${user.name}${latestTimestamp}&limit=200&format=json`)
      const result = JSON.parse(await response.text());
      const tracks = { ...result.recenttracks };
      console.log(`http://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&api_key=${process.env.LASTFM_API_KEY}&user=${user.name}${latestTimestamp}&limit=200&format=json`);

      if (tracks.track.length) {
        // Transform the original array
        const transformedArray = transformArray(tracks.track);

        // Get artist country and tags
        console.log('Getting artist country and tags...');
        const artistInfo = await getArtistCountryAndTags(mongoClient, transformedArray.artists);
        const albumYears = await getAlbumYear(mongoClient, transformedArray.albums, transformedArray.albumNames, transformedArray.albumArtists);

        // Create a map for quick lookup
        const artistInfoMap = new Map(artistInfo.map(info => [info.artist, info]));
        const albumYearMap = new Map(albumYears.map(info => [info.album, info.year]));
        const arrayToPersist: Track[] = [];

        // Update each track in the transformed array
        for (const artist in transformedArray.transformedData) {
          for (const album in transformedArray.transformedData[artist]) {
            transformedArray.transformedData[artist][album] = transformedArray.transformedData[artist][album].map(track => {
              const artistData = artistInfoMap.get(artist) || { country: 'Unknown', tags: [] };
              const albumYear = albumYearMap.get(album) || 'Unknown';
              const { url, ...updatedTrack } = {
                ...track,
                user: user.name,
                artistCountry: artistData.country,
                artistTags: artistData.tags,
                albumYear: albumYear,
                image: track.image.filter(img => img.size === 'extralarge')
              };

              arrayToPersist.push(updatedTrack);

              return updatedTrack;
            });
          }
        }

        try {
          await collection.insertMany(arrayToPersist,
            {
              ordered: false
            }
          );
        } catch (error) {
          const mongoError = error as MongoError;
          if (mongoError.code === 11000) { // Duplicate key error E11000 duplicate key error collection
            console.log('Duplicate key error, moving on...');
          } else {
            console.log('Insert Many failed:', mongoError);
          }
        }
        console.log('Finished processing user:', user.name);
      }
    }
  } catch (error) {
    console.log('ERROR:', error);
  }
}

export const config: Config = {
  schedule: "0 * * * *"
}
