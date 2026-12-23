import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';

export * from './schema.js';
// Re-exported so every package uses the same drizzle-orm instance as the schema.
export { and, asc, desc, eq, gte, inArray, isNotNull, lt, notInArray, or, sql } from 'drizzle-orm';
export type { AnyColumn, SQL } from 'drizzle-orm';

export function createDb(url: string) {
  return drizzle({ connection: url, schema, casing: 'snake_case' });
}
