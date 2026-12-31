import { cp } from 'node:fs/promises'
import { compileWindowsPlaytime } from './build/windows-playtime.mjs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const alias = {
  '@shared': resolve('src/shared'),
  '@core': resolve('src/core'),
  '@adapters': resolve('src/adapters'),
  '@renderer': resolve('src/renderer'),
}

/** Dev only: Vite's HMR needs inline scripts and a websocket, so relax the CSP while serving. Builds keep the strict meta tag. */
const devCsp = {
  name: 'mcwl-dev-csp',
  apply: 'serve' as const,
  transformIndexHtml(html: string) {
    return html.replace(
      /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")[^"]*(")/,
      `$1default-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' data: https://cdn.modrinth.com; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' ws://localhost:*; object-src 'none'; base-uri 'none'$2`,
    )
  },
}

/** Only the local test build: pictures from the stand-in of the site. */
const e2eCsp = {
  name: 'mcwl-e2e-csp',
  apply: 'build' as const,
  transformIndexHtml: (html: string) => html.replace("img-src 'self' data:", "img-src 'self' data: http://127.0.0.1:*"),
}

export default defineConfig(({ mode }) => ({
  main: {
    resolve: { alias },
    plugins: [{
      name: 'bundle-skin-mods',
      async writeBundle({ dir }) {
        await cp('resources/bundled/skin-mods', resolve(dir!, 'skin-mods'), { recursive: true })
        if (process.platform === 'win32') compileWindowsPlaytime(resolve(dir!, 'playtime-watch.exe'))
      },
    }],
    // True only for the local update test build (`--mode e2e`); see src/main/update/feedUrl.ts.
    define: { __MCWL_E2E__: JSON.stringify(mode === 'e2e') },
    build: { rollupOptions: { output: { format: 'es' } } },
  },
  preload: {
    resolve: { alias },
    // Sandboxed preload scripts cannot be ES modules (ARCHITECTURE §12): force CommonJS.
    // `netWorker` is the preload of the hidden network window (friends servers, experimental): it needs Node, so that window is not sandboxed.
    build: { rollupOptions: { input: { index: resolve('src/preload/index.ts'), netWorker: resolve('src/preload/netWorker.ts') }, output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: {
    resolve: { alias },
    plugins: [react(), tailwindcss(), devCsp, ...(mode === 'e2e' ? [e2eCsp] : [])],
  },
}))
