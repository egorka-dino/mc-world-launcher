#!/usr/bin/env node
// Writes and signs the update manifest of a release (docs/RELEASE-SECURITY.md).
//   node scripts/sign-update-manifest.mjs <dist-folder> <version> [--windows] [--notes <path>] [--key-file <pem>] [--public-key <pem>]
// The private key (PKCS#8 PEM, ed25519) comes from the MCWL_UPDATE_SIGNING_KEY environment variable (the GitHub secret) or --key-file.
// Output next to the zip: update-manifest.json (version, zip name, size, sha512) and update-manifest.json.sig (base64 ed25519 signature
// over the exact bytes of the json). The result is verified with build/update-public-key.pem before the script succeeds, so a secret
// that does not belong to the key embedded in the app fails here and not on a player's machine.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ZIP_NAME = 'MC-World-Launcher-mac-universal.zip'
export const WINDOWS_INSTALLER = 'MC-World-Launcher-windows-x64-setup.exe'
export const MANIFEST_FILE = 'update-manifest.json'
export const SIGNATURE_FILE = 'update-manifest.json.sig'
export const WINDOWS_MANIFEST_FILE = 'update-manifest-windows.json'

/** The signature covers these exact bytes. */
export function buildManifest(artifactPath, version, name = ZIP_NAME, notesSha256) {
  const bytes = readFileSync(artifactPath)
  return `${JSON.stringify({
    schema: 1,
    product: 'mc-world-launcher',
    version,
    file: name,
    size: statSync(artifactPath).size,
    sha512: createHash('sha512').update(bytes).digest('base64'),
    ...(name === WINDOWS_INSTALLER ? { sha256: createHash('sha256').update(bytes).digest('hex') } : {}),
    ...(notesSha256 ? { notesSha256 } : {}),
  })}\n`
}

export function signText(text, privateKeyPem) {
  return sign(null, Buffer.from(text), createPrivateKey(privateKeyPem)).toString('base64')
}

export function verifyText(text, signatureBase64, publicKeyPem) {
  return verify(null, Buffer.from(text), createPublicKey(publicKeyPem), Buffer.from(signatureBase64, 'base64'))
}

function main(argv) {
  const windows = argv.includes('--windows')
  const args = argv.slice(2).filter((arg) => arg !== '--windows')
  const opt = (name) => {
    const i = args.indexOf(name)
    return i === -1 ? undefined : args.splice(i, 2)[1]
  }
  const keyFile = opt('--key-file')
  const notesFile = opt('--notes')
  const publicKeyFile = opt('--public-key') ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'update-public-key.pem')
  const [dist, version] = args
  if (!dist || !version) throw new Error('usage: sign-update-manifest.mjs <dist-folder> <version> [--windows] [--notes <path>] [--key-file <pem>] [--public-key <pem>]')
  const privateKey = keyFile ? readFileSync(keyFile, 'utf8') : process.env.MCWL_UPDATE_SIGNING_KEY
  if (!privateKey?.includes('PRIVATE KEY')) throw new Error('no signing key: set MCWL_UPDATE_SIGNING_KEY or pass --key-file')
  const artifact = windows ? WINDOWS_INSTALLER : ZIP_NAME
  const manifest = windows ? WINDOWS_MANIFEST_FILE : MANIFEST_FILE
  const notesSha256 = notesFile ? createHash('sha256').update(readFileSync(notesFile)).digest('hex') : undefined
  const text = buildManifest(resolve(dist, artifact), version, artifact, notesSha256)
  const signature = signText(text, privateKey)
  if (!verifyText(text, signature, readFileSync(publicKeyFile, 'utf8'))) {
    throw new Error('the signature does not verify with the public key embedded in the app (wrong signing key?)')
  }
  writeFileSync(resolve(dist, manifest), text)
  writeFileSync(resolve(dist, `${manifest}.sig`), `${signature}\n`)
  console.log(`signed ${manifest} for ${version} (${JSON.parse(text).size} bytes)`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main(process.argv)
  } catch (e) {
    console.error(`::error::${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
  }
}
