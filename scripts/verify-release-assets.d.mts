export const ZIP_NAME: string
export const DMG_NAME: string
export function parseLatestMac(text: string): { version: string | undefined; files: { url: string; sha512?: string; size?: number }[] }
export function verifyAssets(dist: string, version: string, windows?: boolean): string[]
