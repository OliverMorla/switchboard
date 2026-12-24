import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import { minify, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Strict CSP for the built renderer (the dev server needs inline scripts for HMR). connect-src takes http(s): the
// desktop window is a file:// page whose hub is another origin (uploads, drops, speech to text); ws: already reaches any host.
const csp = (): Plugin => ({
  name: 'switchboard-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<!-- csp -->',
      `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self' ws: wss: http: https:; base-uri 'none'; form-action 'none'" />`
    )
})

// The interface's font is needed for the first screen: fetch it beside the script, not after it.
const fontFirst = (): Plugin => ({
  name: 'switchboard-font-first',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler: (_, ctx) => {
      const font = Object.keys(ctx.bundle ?? {}).find((f) => /inter-latin-wght-normal.*\.woff2$/.test(f))
      return font && ctx.filename.endsWith('index.html') ? [{ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: true, href: `./${font}` }, injectTo: 'head-prepend' }] : []
    }
  }
})

// Phones load the app over the network, so it's made smaller. Functions keep their names: the logs show
// where something failed. The terminal library comes minified; doing it twice has broken it before.
const smaller = (): Plugin => ({
  name: 'switchboard-smaller',
  apply: 'build',
  async renderChunk(code, chunk) {
    if (chunk.moduleIds.some((id) => id.includes('@xterm'))) return null
    const r = await minify(chunk.fileName, code, { module: true, compress: true, mangle: { toplevel: true, keepNames: true } })
    if (r.errors.length) this.error(r.errors[0]!.message)
    return { code: r.code, map: null }
  }
})

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        external: ['node-pty'],
        // The window app, the hub that runs on its own in the background, and the wake word's spotter.
        input: { index: resolve('src/main/index.ts'), hub: resolve('src/main/hub-main.ts'), wake: resolve('src/main/wake-engine.ts') }
      }
    }
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: { input: { index: resolve('src/preload/index.ts'), capture: resolve('src/preload/capture.ts'), snip: resolve('src/preload/snip.ts') } }
    }
  },
  renderer: {
    resolve: { alias: { '@': resolve('src/renderer/src'), '@shared': resolve('src/shared') } },
    plugins: [react(), tailwindcss(), csp(), fontFirst(), smaller()],
    build: {
      chunkSizeWarningLimit: 1500,
      rollupOptions: { input: { index: resolve('src/renderer/index.html'), capture: resolve('src/renderer/capture.html'), snip: resolve('src/renderer/snip.html') } }
    }
  }
})
