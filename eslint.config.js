import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

const nodeBuiltins = [
  'assert', 'buffer', 'child_process', 'cluster', 'crypto', 'dgram', 'dns', 'events', 'fs', 'fs/promises', 'http', 'http2',
  'https', 'net', 'os', 'path', 'path/posix', 'path/win32', 'process', 'readline', 'stream', 'tls', 'url', 'util',
  'v8', 'vm', 'worker_threads', 'zlib',
]
const noElectron = { name: 'electron', message: 'electron is only allowed in src/main, src/preload and src/adapters/store/electronStore.ts' }
const noNode = [
  ...nodeBuiltins.map((name) => ({ name, message: 'Node built-ins are not allowed here' })),
  { name: 'child_process', message: 'process execution is not allowed here' },
]
const noNodeProtocol = { group: ['node:*'], message: 'Node built-ins are not allowed here' }
const restricted = (paths, patterns = []) => ({ 'no-restricted-imports': ['error', { paths, patterns }] })

export default tseslint.config(
  { ignores: ['out/**', 'dist/**', 'node_modules/**', '.spike/**', 'coverage/**', 'design/prototype/**', 'design/assets/**', 'design/verification/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: { '@typescript-eslint/consistent-type-imports': 'error' },
  },
  { files: ['src/renderer/**/*.{ts,tsx}'], plugins: { 'react-hooks': reactHooks }, languageOptions: { globals: { ...globals.browser } }, rules: reactHooks.configs.recommended.rules },
  // core: Electron-free
  { files: ['src/core/**/*.ts'], rules: restricted([noElectron]) },
  // shared and renderer: no Electron, no Node
  { files: ['src/shared/**/*.ts'], rules: restricted([noElectron, ...noNode], [noNodeProtocol]) },
  { files: ['src/renderer/**/*.{ts,tsx}'], rules: restricted([noElectron, ...noNode], [noNodeProtocol]) },
)
