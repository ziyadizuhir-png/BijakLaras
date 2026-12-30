import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import pkg from './package.json' with { type: 'json' };

const isAndroidBuild = process.env.BUILD_TARGET === 'android';
const androidVersionName = isAndroidBuild ? process.env.BIJAK_VERSION_NAME : undefined;
if (androidVersionName && !/^\d+\.\d+$/.test(androidVersionName)) {
  throw new Error('Invalid BIJAK_VERSION_NAME');
}
// Keep semantic appVersion for backups/diagnostics; version label omits patch zero.
const beta = process.env.BIJAK_BETA;
const appVersion = androidVersionName
  ? androidVersionName + '.0' + (beta && /^\d+(?:\.\d+)?$/.test(beta) ? '-beta.' + beta : '')
  : pkg.version;

export default defineConfig({
  // Dual build:
  //  - Default (GitHub Pages PWA): https://ziyadizuhir-png.github.io/BijakLaras/
  //  - Android Capacitor APK (BUILD_TARGET=android): relative './' assets inside local WebView
  base: isAndroidBuild ? './' : '/BijakLaras/',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __IS_ANDROID_BUILD__: JSON.stringify(isAndroidBuild),
    __BIJAK_BUILD__: JSON.stringify(process.env.BIJAK_VERSION_CODE && process.env.GITHUB_SHA
      ? process.env.BIJAK_VERSION_CODE + "-" + process.env.GITHUB_SHA.slice(0, 12) : "local"),
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      // Keep virtual:pwa-register/react resolvable on Android while skipping SW generation/registration
      disable: isAndroidBuild,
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
        theme_color: '#141416',
        background_color: '#141416',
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
