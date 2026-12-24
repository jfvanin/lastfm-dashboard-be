import { MongoClient } from "mongodb";
import { AlbumInfo, Artist, ArtistInfo, Track } from "./common-types";
import { getDatabase } from "./db-commons";

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
};


const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Function to transform the array
export const transformArray = (arr: Track[]): { transformedData: Record<string, Record<string, Track[]>>, artists: string[], albums: string[], albumNames: Map<string, string>, albumArtists: Map<string, Artist[]> } => {
  const transformed: Record<string, Record<string, Track[]>> = {};
  const artistNames = new Set<string>();
  const albumKeys = new Set<string>();
  const albumNames = new Map<string, string>();
  const albumArtists = new Map<string, Artist[]>();

  arr.forEach(item => {
    if (!item.date) {
      // Probably it is the currently playing track
      return;
    }
    const artistName = item.artist["#text"];
    const albumKey = item.album.mbid || "Undefined";
    // Collect artist names and album keys
    if (artistName) {
      artistNames.add(artistName);
    }
    if (item.album.mbid) {
      albumKeys.add(item.album.mbid);
      if (item.album["#text"] && !albumNames.has(item.album.mbid)) {
        albumNames.set(item.album.mbid, item.album["#text"]);
      }
      albumArtists.set(item.album.mbid, [...(albumArtists.get(item.album.mbid) || []), item.artist]);
    }

    // Ensure artist exists in transformed object
    if (!transformed[artistName]) {
      transformed[artistName] = {};
    }

    // Ensure album exists within the artist
    if (!transformed[artistName][albumKey]) {
      transformed[artistName][albumKey] = [];
    }

    // Add the track to the appropriate album
    transformed[artistName][albumKey].push(item);
  });

  // Sort tracks within each album by 'uts' date
  for (const artist in transformed) {
    for (const album in transformed[artist]) {
      transformed[artist][album].sort((a, b) => {
        if (!a.date?.uts) {
          return 1;
        } else if (!b.date?.uts) {
          return -1;
        }
        return parseInt(a.date.uts) - parseInt(b.date.uts);
      });
    }
  }

  return {
    transformedData: transformed,
    artists: Array.from(artistNames),
    albums: Array.from(albumKeys),
    albumNames,
    albumArtists
  };
};

export const getArtistCountryAndTags = async (mongoClient: Promise<MongoClient>, artists: string[]): Promise<ArtistInfo[]> => {
  const processedList: ArtistInfo[] = [];
  const processedFromDbList: ArtistInfo[] = [];

  const database = await getDatabase(await mongoClient);
  const collection = database.collection('artist');

  const dbArtists = await collection.find({
    artist: { $in: artists }
  }).toArray();

  for (const artist of artists) {
    if (dbArtists.some(dbArtist => dbArtist.artist === artist)) {
      const dbArtist = dbArtists.find(dbArtist => dbArtist.artist === artist);
      processedFromDbList.push({
        artist,
        country: dbArtist?.country,
        tags: dbArtist?.tags,
      });
      continue;
    }

    try {
      const response = await fetch(`https://musicbrainz.org/ws/2/artist/?query=${artist}&fmt=json`, {
        headers: {
          'User-Agent': 'LastFmMeneDashboard/1.1(jozeh5@gmail.com)'
        }
      });
      const apiResult = JSON.parse(await response.text());
      const artistRetrieved = apiResult.artists[0] || null;
      let country = "Unknown";
      if (artistRetrieved?.area?.type === "Country") {
        country = artistRetrieved.area.name;
      } else if (artistRetrieved && artistRetrieved["begin-area"]?.type === "Country") {
        country = artistRetrieved["begin-area"].name;
      }
      processedList.push({
        artist,
        country,
        tags: artistRetrieved?.tags?.filter((tag: { count: number; name: string; }) => tag.count >= 2).map((tag: { name: string; }) => tag.name) || [],
      });
      // Delay for 1 second before making the next request
      await delay(800);
    } catch (error) {
      console.log('ERROR onm getArtistCountryAndTags req:', error);
    }
  }

  if (processedList.length > 0) {
    try {
      // Upsert instead of insert: overlapping runs may be saving the same artist
      await collection.bulkWrite(processedList.map(({ artist, ...info }) => ({
        updateOne: {
          filter: { artist },
          update: { $setOnInsert: { artist, ...info } },
          upsert: true
        }
      })), { ordered: false });
    } catch (error) {
      console.log('ERROR:', error);
    }
  }

  return processedList.concat(processedFromDbList);
};

interface ArtistCredit {
  name: string;
  artist: { id: string; name: string; };
}

// Lower case, without accents, punctuation or a leading article, so "The Beatles" and "Beatles" are the same
const normalizeArtistName = (name: string): string =>
  name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(the|os|as) /, '');

// "Paul McCartney & Wings" is a collaboration of "Paul McCartney", but "The Guess Who" isn't one of "The Who"
const isCollaborationOf = (name: string, artist: string): boolean =>
  name.startsWith(`${artist} `) && /^(and|e|y|with|feat|ft|featuring|vs|x) /.test(name.slice(artist.length + 1));

// Last.fm sometimes sends the id of another artist's album with the same title
export const isSameArtist = (scrobbleArtists: Artist[], credits: ArtistCredit[]): boolean =>
  scrobbleArtists.some(scrobbleArtist => credits.some(credit => {
    if ((scrobbleArtist.mbid && scrobbleArtist.mbid === credit.artist.id) || scrobbleArtist["#text"] === credit.artist.name) {
      return true;
    }
    const scrobbleName = normalizeArtistName(scrobbleArtist["#text"]);
    return [credit.name, credit.artist.name].map(normalizeArtistName).some(creditName =>
      scrobbleName !== '' && creditName !== '' &&
      (scrobbleName === creditName || isCollaborationOf(scrobbleName, creditName) || isCollaborationOf(creditName, scrobbleName))
    );
  }));

export const getAlbumYear = async (mongoClient: Promise<MongoClient>, albums: string[], albumNames: Map<string, string>, albumArtists: Map<string, Artist[]>): Promise<AlbumInfo[]> => {
  const processedList: AlbumInfo[] = [];
  const processedFromDbList: AlbumInfo[] = [];

  const database = await getDatabase(await mongoClient);
  const collection = database.collection('album');

  const dbAlbums = await collection.find({
    album: { $in: albums }
  }).toArray();

  // Couldn't do it on Promise.all due to the delay required by musicbrainz rate limit
  for (const album of albums) {
    if (dbAlbums.some(dbAlbum => dbAlbum.album === album)) {
      const dbAlbum = dbAlbums.find(dbAlbum => dbAlbum.album === album);
      processedFromDbList.push({
        album,
        year: dbAlbum?.year,
      });
      continue;
    }

    const name = albumNames.get(album);

    try {
      const response = await fetch(`https://musicbrainz.org/ws/2/release-group/?release=${album}&inc=artist-credits&fmt=json`, {
        headers: {
          'User-Agent': 'LastFmMeneDashboard/1.1(jozeh5@gmail.com)'
        }
      });
      console.log('response2:', response);
      const apiResult = JSON.parse(await response.text());
      const albumRetrieved = apiResult?.["release-groups"]?.[0] || null;
      const sameArtist = isSameArtist(albumArtists.get(album) || [], albumRetrieved?.["artist-credit"] || []);
      if (albumRetrieved && !sameArtist) {
        console.log('Year ignored, the album id belongs to another artist:', album, name);
      }
      if (albumRetrieved && sameArtist && (albumRetrieved["primary-type"] !== "Compilation" &&
        !albumRetrieved["secondary-types"].includes("Compilation"))) {
        processedList.push({
          album,
          ...(name && { name }),
          year: parseInt(albumRetrieved["first-release-date"].split('-')[0]),
        });
      } else {
        processedList.push({
          album,
          ...(name && { name }),
        });
      }

      // Delay for half second before making the next request
      await delay(800);
    } catch (error) {
      console.log('ERROR on getAlbumYear req:', error);
    }
  }

  if (processedList.length > 0) {
    try {
      // Upsert instead of insert: overlapping runs may be saving the same album
      await collection.bulkWrite(processedList.map(({ album, ...info }) => ({
        updateOne: {
          filter: { album },
          update: { $setOnInsert: { album, ...info } },
          upsert: true
        }
      })), { ordered: false });
    } catch (error) {
      console.log('ERROR:', error);
    }
  }
  return processedList.concat(processedFromDbList);
};