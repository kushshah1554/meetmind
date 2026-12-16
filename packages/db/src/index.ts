import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';

export * from './schema.js';

export function createDb(url: string) {
  return drizzle({ connection: url, schema, casing: 'snake_case' });
}
