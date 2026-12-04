const numberFormat = new Intl.NumberFormat('ru-RU')
const byteFormat = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

export function formatNumber(value: number) {
  return numberFormat.format(value)
}

export function formatMb(bytes: number) {
  const mb = bytes / 1_048_576
  return mb > 0 && mb < 10 ? byteFormat.format(mb) : formatNumber(Math.round(mb))
}

export function percentDone(done: number, total: number | null): number | undefined {
  if (total === null || total <= 0) return undefined
  return Math.max(0, Math.min(100, Math.floor((done / total) * 100)))
}
