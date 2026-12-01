import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// GitHub Pages では https://<user>.github.io/karada-teiten/ で配信する
const PAGES_BASE = '/karada-teiten/'
// 動画を重ねる画面の推論の部品（public/vendor/ort-<版>/。scripts/copy-ort.mjs）の版
const ORT_VERSION = (JSON.parse(readFileSync('node_modules/onnxruntime-web/package.json', 'utf8')) as { version: string }).version

export default defineConfig(({ command }) => ({
  base: command === 'build' ? PAGES_BASE : '/',
  define: { __ORT_VERSION__: JSON.stringify(ORT_VERSION) },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/icon.svg', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'からだ定点 — 姿勢の記録と運動',
        short_name: 'からだ定点',
        description: '写真から姿勢を測り、過去と比べ、次の運動につなげるアプリ。画像は端末内で処理します。',
        lang: 'ja',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        orientation: 'portrait',
        theme_color: '#10282F',
        background_color: '#F2F5F4',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // アプリ本体は事前キャッシュ。モデル・WASM・フォントは大きいので使った時にキャッシュする
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        globIgnores: ['**/mediapipe/**', '**/models/**'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallback: 'index.html',
        runtimeCaching: [
          {
            urlPattern: ({ url }) => /\/(models|mediapipe)\//.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'pose-assets-v1', expiration: { maxEntries: 12 } },
          },
          {
            // 点の推定の部品（onnxruntime-web の WASM）
            urlPattern: ({ url }) => url.pathname.endsWith('.wasm') && url.pathname.includes('/assets/'),
            handler: 'CacheFirst',
            options: { cacheName: 'ort-wasm-v1', expiration: { maxEntries: 4 } },
          },
          {
            // 動画を重ねる画面の推論の部品（フォルダの名前に版が入っている）
            urlPattern: ({ url }) => url.pathname.includes('/vendor/ort-'),
            handler: 'CacheFirst',
            options: { cacheName: 'ort-vendor-v1', expiration: { maxEntries: 12 } },
          },
          {
            urlPattern: ({ url }) => url.pathname.endsWith('/overlay/rtm-worker.mjs'),
            handler: 'NetworkFirst',
            options: { cacheName: 'overlay-worker-v1', expiration: { maxEntries: 2 } },
          },
          {
            urlPattern: ({ url }) => url.pathname.endsWith('.woff2'),
            handler: 'CacheFirst',
            options: { cacheName: 'fonts-v1', expiration: { maxEntries: 400 } },
          },
        ],
      },
    }),
  ],
  build: {
    chunkSizeWarningLimit: 1200,
  },
}))
