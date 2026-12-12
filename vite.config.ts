import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * In production builds (GitHub Pages), index.html enforces `connect-src 'none'`
 * for strict zero-trust offline privacy. During `vite` dev server (`serve`),
 * relax `connect-src` so Vite's HMR WebSocket can connect locally.
 */
function cspDevRelaxPlugin(): Plugin {
  return {
    name: 'csp-dev-relax',
    transformIndexHtml(html, ctx) {
      if (ctx.server) {
        return html.replace("connect-src 'none'", "connect-src 'self' ws: wss:");
      }
      return html;
    },
  };
}

const basePath = process.env.VITE_BASE_PATH || '/tcx-hr-merger/';

export default defineConfig({
  base: basePath,
  worker: {
    format: 'es',
  },
  plugins: [
    cspDevRelaxPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons/icon-192.svg', 'icons/icon-512.svg'],
      manifest: {
        name: 'Garmin TCX HeartRate Merger',
        short_name: 'TCX HR Merger',
        description:
          'Offline-first Zero-Trust tool to merge passive Garmin watch heart rate data into TCX activities using Cubic Spline interpolation.',
        theme_color: '#0b1120',
        background_color: '#0b1120',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [
          {
            src: 'icons/icon-192.svg',
            sizes: '192x192',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
          {
            src: 'icons/icon-512.svg',
            sizes: '512x512',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest}'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
      },
    }),
  ],
});
