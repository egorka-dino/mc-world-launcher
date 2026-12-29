export interface Screenshot {
  id: string
  takenAt: number
}

export type ScreenshotSize = 'thumbnail' | 'full'
export type TelegramShareResult = 'shared' | 'copied' | 'unavailable'
