import type { InstallProgress as InstallProgressData } from '@shared/lifecycle'
import { t } from '../i18n/t'
import { formatMb, formatNumber, percentDone } from '../lib/format'
import { Progress } from './Progress'

export function installAnnouncement(progress: InstallProgressData) {
  const phase = progress.step === 'java' ? t('progress.java') : t('progress.game')
  const percent = percentDone(progress.doneBytes, progress.totalBytes)
  return percent === undefined
    ? phase
    : t('progress.announce', { phase, percent: Math.floor(percent / 25) * 25 })
}

export function InstallProgress({ progress }: { progress: InstallProgressData }) {
  const { step, phase, doneBytes, totalBytes, doneFiles, totalFiles } = progress
  const label = step === 'java' || phase === 'runtime' ? t('progress.java') : t(`progress.${phase}`)
  const percent = percentDone(doneBytes, totalBytes)
  const files =
    totalFiles === null || percent === undefined
      ? t('progress.filesDone', { done: formatNumber(doneFiles) })
      : t('progress.files', { done: formatNumber(doneFiles), total: formatNumber(totalFiles) })
  const details =
    percent !== undefined && totalBytes !== null
      ? `${t('progress.bytes', { done: formatMb(doneBytes), total: formatMb(totalBytes) })} · ${files}`
      : files

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="truncate" title={label}>
          {label}
        </span>
        {percent !== undefined && (
          <strong className="shrink-0 font-semibold tabular-nums">{percent} %</strong>
        )}
      </div>
      <Progress label={label} {...(percent === undefined ? {} : { percent })} />
      <div className="truncate text-[13px] text-text-soft tabular-nums" title={details}>
        {details}
      </div>
    </div>
  )
}
