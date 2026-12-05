import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const API_TARGET = process.env.DG_API_URL ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // Our own service worker (src/sw.ts): app-shell caching now, push and offline trip info later.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'prompt',
      injectRegister: false,
      // The manifest is a static file in public/ so it stays host-agnostic and hand-checked.
      manifest: false,
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        // The map needs signal anyway, so MapLibre (about 1.5 MB) isn't saved for offline; nor is
        // hls.js, which only Media's videos load (they need signal too).
        globIgnores: ['**/MapView-*', '**/LocationMap-*', '**/maplibre-gl-*', '**/hls-*'],
      },
      devOptions: { enabled: false },
    }),
  ],
  build: {
    target: 'es2022',
    sourcemap: true,
    // MapLibre is one big chunk, loaded only when a map is first shown.
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
    proxy: {
      // Keep the browser's Host header so origin and passkey checks match the dev address.
      '/api': { target: API_TARGET, changeOrigin: false, ws: true },
    },
  },
  test: {
    name: 'web',
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
