// Vite configuration for the PineVault web app (frontend/). See AGENTS.md §3, DESIGN.md §6.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';

export default defineConfig({
  plugins: [
    react(),
    // The PWA phase (AGENTS.md §3, DESIGN.md §5 "PWA later, not now" — this is that later).
    // Option names verified against the installed vite-plugin-pwa@1.3.0 and workbox-build@7.4.1 type
    // definitions rather than from memory, per AGENTS.md §11.
    VitePWA({
      // The app replaces itself as soon as a new build is fetched. Nothing in Screens.md specifies an
      // "update available" prompt, and inventing one would be inventing product behaviour — so the
      // update is silent rather than a UI nobody designed.
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      // No service worker in dev: it would sit in front of Vite's HMR and make every change look
      // cached. This is also the plugin's default, stated here so it reads as a decision.
      devOptions: { enabled: false },
      manifest: {
        name: 'PineVault',
        short_name: 'PineVault',
        description: "Your household's shared, redundant file vault.",
        // Matches the light `--bg` token and the theme-color meta in index.html. Deliberately the quiet
        // surface rather than the accent: DESIGN.md §6.1 asks for calm chrome and one restrained accent,
        // and the accent already carries the icon.
        theme_color: '#F8FAF9',
        background_color: '#F8FAF9',
        display: 'standalone',
        start_url: '/files',
        scope: '/',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          // A solid shape reaching the canvas edges survives any mask Android applies, so the same file
          // serves both purposes.
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The shell and its assets — nothing user-specific is precacheable by construction, because
        // everything a member owns arrives from the API at runtime.
        //
        // `png` and `webmanifest` are deliberately absent: the plugin already adds the manifest and the
        // icons it declares, and globbing them too put three duplicate URLs in the precache manifest.
        globPatterns: ['**/*.{js,css,html,ico,svg,woff,woff2}'],
        navigateFallback: '/index.html',
        // **The service worker never touches /api.** There is deliberately no `runtimeCaching` entry for
        // it, and navigations to it are denied the shell.
        //
        // This is the security decision in this file, and it is the restrictive one (AGENTS.md §12 "fail
        // safe"). Cache Storage is scoped to the origin, not to the session — so an API response cached
        // by the service worker while one member is signed in would still be there, and still servable,
        // after they sign out and somebody else in the household signs in on the same browser. That is
        // cross-member data access, exactly what golden rule §2 #4 exists to prevent, and a service
        // worker is the worst place to try to reason about it because it outlives the page.
        //
        // Offline metadata is therefore cached by the app instead, in a store keyed by the signed-in
        // user and cleared on sign-out (src/lib/offlineMetadata.ts). `/api/download/*` is never cached
        // anywhere: file plaintext does not belong in a browser cache at all.
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    // Dev-time proxy so VITE_API_BASE_URL=/api (.env.example) hits the backend without CORS.
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
});
