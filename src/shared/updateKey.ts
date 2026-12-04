/**
 * Public half of the update-signing key (ed25519, SubjectPublicKeyInfo DER, base64). The release workflow signs
 * `update-manifest.json` with the private half (GitHub environment `release`, secret MCWL_UPDATE_SIGNING_KEY); the app
 * refuses any update whose manifest does not verify against this key. A test keeps it equal to build/update-public-key.pem.
 * Rotation: docs/RELEASE-SECURITY.md.
 */
export const UPDATE_PUBLIC_KEY = 'MCowBQYDK2VwAyEABIG1iaeNUc5jGfTbOVM7liDtEYGCqnj3TigJcfqi3Lw='
