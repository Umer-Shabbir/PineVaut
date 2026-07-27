// Drizzle Kit config (backend/) — points at the schema and migration output (ARCHITECTURE.md §4).
// Scaffold placeholder — confirm the exact config shape against current drizzle-kit docs and
// wire in the typed config module at implementation time (AGENTS.md §11).

export default {
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? '',
  },
};
