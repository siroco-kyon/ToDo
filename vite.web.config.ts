import { resolve } from 'path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Standalone web build of the existing React renderer (src/renderer/src).
// The same components run unchanged in the browser; only the entry differs:
// web/main.tsx installs an HTTP/WebSocket-backed `window.api` instead of the
// Electron preload bridge.
const SERVER_PORT = process.env.SERVER_PORT || '4577'

export default defineConfig({
  root: resolve(__dirname, 'web'),
  resolve: {
    alias: {
      '@renderer': resolve(__dirname, 'src/renderer/src'),
      '@preload': resolve(__dirname, 'src/preload/index.ts')
    }
  },
  plugins: [react()],
  server: {
    port: 5273,
    strictPort: true,
    proxy: {
      '/api': { target: `http://localhost:${SERVER_PORT}`, changeOrigin: false },
      '/ws': { target: `ws://localhost:${SERVER_PORT}`, ws: true }
    }
  },
  build: {
    outDir: resolve(__dirname, 'dist-web'),
    // 先読みに失敗したファイルは Chrome が失敗のまま覚え、画面を読み直せなくなる（lib/lazyView.ts）。社内 LAN なので先読みはしない
    modulePreload: false,
    // 画面ごとに分けた CSS も、読めなかったあとに読み直せない（カンバンと進捗が出なくなる）。小さいので1つにまとめる
    cssCodeSplit: false,
    emptyOutDir: true
  }
})
