/** Where releases live. One constant per URL: moving hosting later means one launcher release that changes these. */

/** Same value as `publish.url` in electron-builder.yml (a test keeps them equal). */
export const UPDATE_FEED_URL = 'https://github.com/egorka-dino/mc-world-launcher/releases/latest/download'
/** Where people download the launcher (also the "download it again" fallback of the updater). */
export const DOWNLOAD_PAGE_URL = 'https://mc-world.egorka.fun/launcher'
export const RELEASES_PAGE_URL = 'https://github.com/egorka-dino/mc-world-launcher/releases'
