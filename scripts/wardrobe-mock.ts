/**
 * Local MC World stand-in for the wardrobe (sign-in, `/api/launcher/me`, `/api/launcher/wardrobe/*`), see
 * tests/helpers/wardrobeMockServer.ts. Run it, then start a local test build pointed at it:
 *   pnpm exec tsx scripts/wardrobe-mock.ts 8787
 *   MCWL_SITE_ORIGIN=http://127.0.0.1:8787 MCWL_E2E_OPEN_VIA=http://127.0.0.1:8787/__mock/open pnpm exec electron-vite dev --mode e2e
 * Control: POST /__mock/config {"subject":"mock-sasha"|"mock-alex","deny":true,"unavailable":true,"delayMs":800}
 */
import { startWardrobeMock } from '../tests/helpers/wardrobeMockServer'

const mock = await startWardrobeMock({ port: Number(process.argv[2] ?? 8787) })
console.log(`wardrobe mock on ${mock.origin} (accounts: ${mock.accounts.map((a) => `${a.subject}=${a.nickname}`).join(', ')})`)
process.on('SIGINT', () => void mock.close().then(() => process.exit(0)))
