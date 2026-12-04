import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => ({
  root: 'src/renderer',
  resolve: { alias: { '@shared': resolve('src/shared') } },
  define: {
    __MCWL_FAKE_ERROR__: JSON.stringify(loadEnv(mode, process.cwd(), 'MCWL_')['MCWL_FAKE_ERROR'] ?? ''),
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'mcwl-ui-dev-csp',
      apply: 'serve',
      transformIndexHtml(html) {
        return html.replace(
          /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")[^"]*(")/,
          "$1default-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' ws:; object-src 'none'; base-uri 'none'$2",
        )
      },
    },
  ],
}))
