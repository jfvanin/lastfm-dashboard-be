import { Db, MongoClient } from 'mongodb';

export const loadDB = async (): Promise<MongoClient> => {
  const mongoClient = new MongoClient(String(process.env.MONGODB_URI), { auth: { username: process.env.MONGODB_USER, password: process.env.MONGODB_PASSWORD } });
  const clientPromise = mongoClient.connect();
  return clientPromise;
}

export const getDatabase = async (client: MongoClient): Promise<Db> => {
  const database = client.db(process.env.MONGODB_DATABASE);
  return database;
}

// Returns the stored spelling of a user name, ignoring surrounding spaces and upper/lower case,
// or the trimmed name when the user doesn't exist yet
export const resolveUserName = async (database: Db, name: string): Promise<string> => {
  const trimmedName = name.trim();
  const user = await database.collection('user').findOne(
    { name: trimmedName },
    { collation: { locale: 'en', strength: 2 } }
  );
  return user?.name ?? trimmedName;
}
