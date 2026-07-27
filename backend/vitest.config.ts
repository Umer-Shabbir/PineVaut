// Vitest config (backend/) — resolves the same "@/*" alias as tsconfig.json so tests can
// import with the same paths as source (AGENTS.md §4).
import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    environment: 'node',
    // Only the TypeScript sources are the tests. Nothing is compiled anywhere any more (`pnpm build`
    // is a no-emit typecheck, ARCHITECTURE.md §9), but keeping this scoped to src/ means a stray
    // build artifact can never double every database-backed test against the same dev database.
    include: ['src/**/*.test.ts'],
    // These are integration tests against a real Neon branch, whose free tier adds round-trip
    // latency and autosuspends when idle (ARCHITECTURE.md §9, §10). A test that walks a small tree
    // is a dozen network hops, which vitest's 5s default turns into a false failure.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // One file at a time, because these share one Neon branch and some of the code under test reads
    // *pool-wide* state on purpose: the chunk allocator chooses from every active `google_accounts`
    // row, and the removal preflight counts them (src/services/storage.ts, src/services/accounts.ts).
    // Two files creating pooled accounts concurrently would each see the other's and place copies on
    // them — so the interference is a property of the code being correct, not a flake to retry.
    fileParallelism: false,
  },
});
