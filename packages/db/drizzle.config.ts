import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';

// Does not override variables already set in the environment.
if (existsSync('../../.env')) process.loadEnvFile('../../.env');

const url = process.env.DATABASE_URL;

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  casing: 'snake_case',
  // `generate` needs no database; `migrate` fails with its own message if the url is missing.
  ...(url ? { dbCredentials: { url } } : {}),
});
