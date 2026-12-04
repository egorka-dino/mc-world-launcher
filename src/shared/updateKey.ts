/**
 * Public half of the update-signing key (ed25519, SubjectPublicKeyInfo DER, base64). The release workflow signs
 * `update-manifest.json` with the private half (kept only as a secret of the GitHub `release` environment); the app
 * refuses any update whose manifest does not verify against this key. A test keeps it equal to build/update-public-key.pem.
 * Rotation: docs/RELEASE-SECURITY.md.
 */
export const UPDATE_PUBLIC_KEY = 'MCowBQYDK2VwAyEABIG1iaeNUc5jGfTbOVM7liDtEYGCqnj3TigJcfqi3Lw='
/**
 * Keys the launcher accepts. Normally just the current one; during a key rotation a release carries the old and the new key
 * (RELEASE-SECURITY.md), so launchers that update to it can verify the release signed with the next key.
 */
export const UPDATE_PUBLIC_KEYS: readonly string[] = [UPDATE_PUBLIC_KEY]
