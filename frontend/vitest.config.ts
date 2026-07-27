// Vitest config (frontend/) — jsdom environment for React components, and the same "@/*"
// alias as tsconfig.json / vite.config.ts (AGENTS.md §4).
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    // Component tests need a DOM. This requires Node with unflagged `require(esm)` — jsdom's
    // `html-encoding-sniffer` reaches for an ESM-only module through `require()`, so on Node < 20.19 the
    // worker died before any test ran. Pure-logic tests opt out per file with a
    // `// @vitest-environment node` docblock, which is why one test file predates that upgrade.
    environment: 'jsdom',
    // Unmounts each test's render — see the file for why this isn't automatic here.
    setupFiles: ['./vitest.setup.ts'],
  },
});
