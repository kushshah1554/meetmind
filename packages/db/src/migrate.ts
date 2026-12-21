// Runs in the deployed image, which has no drizzle-kit: `node dist/migrate.js`.
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './index.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const db = createDb(url);
await migrate(db, { migrationsFolder: new URL('../migrations', import.meta.url).pathname });
await db.$client.end();
console.log('migrations applied');
