import { useId, useRef, useState } from 'react'
import { clampMemory, settingsLimits } from '@shared/settings'
import { t } from '../../i18n/t'
import { formatNumber } from '../../lib/format'

const rangeKeys = new Set([
  'ArrowLeft',
  'ArrowDown',
  'ArrowRight',
  'ArrowUp',
  'Home',
  'End',
  'PageUp',
  'PageDown',
])
const gb = (mb: number) => formatNumber(mb / 1024)

export function MemorySetting({
  memory,
  total,
  disabled,
  onSave,
}: {
  memory: number
  total: number
  disabled: boolean
  onSave(value: number): Promise<boolean>
}) {
  const id = useId()
  const limits = settingsLimits(total)
  const [draft, setDraft] = useState<number>()
  const control = useRef<'pointer' | 'keyboard' | undefined>(undefined)
  const saveSequence = useRef(0)
  const value = clampMemory(draft ?? memory, limits)
  const high = value > limits.warnAboveMb
  const hint = t('settings.memoryHint', { total: gb(total), rec: gb(limits.recommendedMb) })
  const fill =
    limits.maxMb === limits.minMb ? 0 : ((value - limits.minMb) / (limits.maxMb - limits.minMb)) * 100

  async function commit(next: number) {
    control.current = undefined
    const sequence = ++saveSequence.current
    if (next !== memory) await onSave(next)
    if (saveSequence.current === sequence) setDraft(undefined)
  }

  return (
    <section className="settings-field settings-grid">
      <h2 className="text-lg font-semibold">
        <label htmlFor={id}>{t('settings.memory')}</label>
      </h2>
      <div className="flex items-center gap-5">
        <input
          id={id}
          type="range"
          min={limits.minMb}
          max={limits.maxMb}
          step={limits.stepMb}
          value={value}
          aria-describedby={high ? `${id}-warning` : undefined}
          title={hint}
          aria-valuetext={t('settings.gb', { value: gb(value) })}
          disabled={disabled}
          style={{
            backgroundImage: `linear-gradient(to right, var(--color-accent) ${fill}%, var(--color-panel-3) ${fill}%)`,
          }}
          className="h-8 min-w-0 flex-1 appearance-none rounded-sm bg-no-repeat [background-position:center] [background-size:100%_8px] disabled:opacity-50 [&::-webkit-slider-thumb]:size-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-accent [&::-webkit-slider-thumb]:bg-text"
          onPointerDown={(event) => {
            control.current = 'pointer'
            event.currentTarget.setPointerCapture?.(event.pointerId)
          }}
          onPointerUp={(event) => {
            if (control.current === 'pointer') void commit(event.currentTarget.valueAsNumber)
          }}
          onPointerCancel={() => {
            control.current = undefined
            setDraft(undefined)
          }}
          onKeyDown={(event) => {
            if (!rangeKeys.has(event.key)) return
            control.current = 'keyboard'
            if (event.key === 'PageUp' || event.key === 'PageDown') {
              event.preventDefault()
              const delta = event.key === 'PageUp' ? 1024 : -1024
              setDraft(clampMemory(value + delta, limits))
            }
          }}
          onKeyUp={() => {
            if (control.current === 'keyboard') void commit(value)
          }}
          onBlur={() => {
            if (control.current === 'keyboard') void commit(value)
          }}
          onChange={(event) => {
            const next = event.currentTarget.valueAsNumber
            setDraft(next)
            if (!control.current) void commit(next)
          }}
        />
        <output htmlFor={id} className="min-w-[5ch] text-right font-semibold tabular-nums">
          {t('settings.gb', { value: gb(value) })}
        </output>
      </div>
      {high && (
        <p id={`${id}-warning`} className="text-[13px] text-accent-2">
          {t('settings.memoryHigh')}
        </p>
      )}
    </section>
  )
}
