import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Strict CSP for the built renderer (the dev server needs inline scripts for HMR).
const csp = (): Plugin => ({
  name: 'switchboard-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<!-- csp -->',
      `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'" />`
    )
})

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        external: ['node-pty'],
        // The window app, and the hub that runs on its own in the background.
        input: { index: resolve('src/main/index.ts'), hub: resolve('src/main/hub-main.ts') }
      }
    }
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: { input: { index: resolve('src/preload/index.ts'), capture: resolve('src/preload/capture.ts') } }
    }
  },
  renderer: {
    resolve: { alias: { '@': resolve('src/renderer/src'), '@shared': resolve('src/shared') } },
    plugins: [react(), tailwindcss(), csp()],
    build: {
      chunkSizeWarningLimit: 1500,
      rollupOptions: { input: { index: resolve('src/renderer/index.html'), capture: resolve('src/renderer/capture.html') } }
    }
  }
})
