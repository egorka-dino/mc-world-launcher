/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads hooks as CommonJS */
// electron-builder afterSign hook. `pnpm dist:mac` (no Developer ID) disables identity discovery, which leaves
// Electron's linker-only ad-hoc signature on the main binary and no sealed resources; Gatekeeper then calls a
// downloaded copy "damaged" with no way to open it. With MCWL_ADHOC_SIGN=1 the whole bundle is ad-hoc signed
// (deep, sealed resources), which gives the normal "Apple could not verify" dialog with "Open Anyway".
// With --universal electron-builder calls this hook once, for the merged universal app (the per-arch temp apps are
// not passed through afterSign), so the signature is made over the final bundle.
// Without the variable (dist:mac:signed, CI) nothing happens here and real signing/notarization is untouched.
const { execFileSync } = require('node:child_process')
const path = require('node:path')

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin' || process.env.MCWL_ADHOC_SIGN !== '1') return
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  console.log(`  • ad-hoc signing  app=${app}`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' })
}
