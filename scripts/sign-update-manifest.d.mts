export const ZIP_NAME: string
export const MANIFEST_FILE: string
export const SIGNATURE_FILE: string
export const WINDOWS_INSTALLER: string
export const WINDOWS_MANIFEST_FILE: string
export function buildManifest(zipPath: string, version: string, name?: string, notesSha256?: string): string
export function signText(text: string, privateKeyPem: string): string
export function verifyText(text: string, signatureBase64: string, publicKeyPem: string): boolean
