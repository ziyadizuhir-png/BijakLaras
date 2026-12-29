import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import pkg from './package.json' with { type: 'json' };

const appVersion = pkg.version;

export default defineConfig({
  // GitHub Pages project site: https://ziyadizuhir-png.github.io/BijakLaras/
  base: '/BijakLaras/',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Bijak Laras',
        short_name: 'Bijak Laras',
        description:
          'Cari bunyi IEM yang betul-betul sesuai dengan telinga sendiri — lokal tanpa cloud.',
        lang: 'ms',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'portrait',
        theme_color: '#0E0F12',
        background_color: '#0E0F12',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // includeAssets (icon.svg, apple-touch-icon.png), manifest.icons (pwa-*.png),
        // and manifest.webmanifest are automatically added to the precache manifest by VitePWA.
        cacheId: `bijak-laras-v${appVersion}`,
        globPatterns: ['**/*.{js,css,html,ico,txt}'],
        cleanupOutdatedCaches: true,
        clientsClaim: false,
        navigateFallback: 'index.html',
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ],
});
