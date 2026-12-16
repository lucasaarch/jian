import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema.ts',
  out: './migrations',
  casing: 'snake_case',
  schemaFilter: ['jian'],
  migrations: { schema: 'jian_migrations' },
  strict: true,
});
