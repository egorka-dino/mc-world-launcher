import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const alias = {
  '@shared': resolve('src/shared'),
  '@core': resolve('src/core'),
  '@adapters': resolve('src/adapters'),
  '@renderer': resolve('src/renderer'),
}

// `pnpm test` never touches the internet. `pnpm test:network` sets MCWL_NETWORK=1 and runs only *.network.test.ts.
const network = process.env['MCWL_NETWORK'] === '1'

export default defineConfig({
  resolve: { alias },
  test: {
    passWithNoTests: true,
    projects: network
      ? [{ extends: true, test: { name: 'network', environment: 'node', include: ['tests/**/*.network.test.ts'], testTimeout: 60_000 } }]
      : [
          {
            extends: true,
            test: {
              name: 'node',
              environment: 'node',
              include: ['tests/**/*.test.ts'],
              exclude: ['tests/**/*.network.test.ts', 'tests/unit/renderer/**'],
            },
          },
          {
            extends: true,
            test: {
              name: 'renderer',
              environment: 'jsdom',
              include: ['tests/unit/renderer/**/*.test.{ts,tsx}'],
            },
          },
        ],
    coverage: { provider: 'v8', include: ['src/**'] },
  },
})
