import 'dotenv/config'
import { Context } from '@netlify/functions'
import { corsHeaders } from '../../../src/commons';
import { getDatabase, loadDB, resolveUserName } from '../../../src/db-commons';

const mongoClient = loadDB();

export default async (request: Request, context: Context) => {
  try {
    const url = new URL(request.url)
    const userParam = url.searchParams.get('user')?.trim();
    if (!userParam) {
      throw new Error('User param not defined');
    }

    const database = await getDatabase(await mongoClient);
    const user = await resolveUserName(database, userParam);
    const collection = database.collection('user');
    const result = await collection.findOne({ name: user });

    return new Response(result ? JSON.stringify(result) : 'User not found', {
      headers: {
        'Content-Type': 'application/json',
        ...corsHeaders
      }
    });
  } catch (error) {
    return new Response(error.toString(), {
      status: 500,
    });
  }
}
