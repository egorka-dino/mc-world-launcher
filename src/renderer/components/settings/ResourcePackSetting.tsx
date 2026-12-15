import { useEffect, useId, useState } from 'react'
import { RotateCw } from 'lucide-react'
import type { LauncherBridge } from '@shared/ipc'
import { resourcePackSelectionSchema, WORKSHOP_PACK_NAME } from '@shared/resourcePacks'
import type { ResourcePackChoice, ResourcePackSelection } from '@shared/resourcePacks'
import { invoke } from '../../bridge'
import { t } from '../../i18n/t'
import { IconButton } from '../ui/Button'

const workshop: ResourcePackChoice = { id: 'workshop', name: WORKSHOP_PACK_NAME }

export function ResourcePackSetting({ list, selection, signedIn, onSave }: {
  list: LauncherBridge['settings']['resourcePacks']
  selection: ResourcePackSelection
  signedIn: boolean
  onSave(selection: ResourcePackSelection): Promise<boolean>
}) {
  const id = useId()
  const [attempt, setAttempt] = useState(0)
  const [catalog, setCatalog] = useState<{ attempt: number; packs: ResourcePackChoice[] | null }>()
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let live = true
    void invoke(list).then((result) => {
      if (live) setCatalog({ attempt, packs: result.ok ? result.value : null })
    })
    return () => { live = false }
  }, [list, attempt])

  const current = catalog?.attempt === attempt ? catalog.packs : undefined
  const packs = [current?.find((pack) => pack.id === 'workshop') ?? workshop]
  if (signedIn && current) packs.push(...current.filter((pack) => pack.id !== 'workshop'))
  const missing = selection !== 'none' && !packs.some((pack) => pack.id === selection)
  const value = missing && !signedIn ? 'workshop' : selection

  return (
    <section className="settings-field settings-grid">
      <label htmlFor={id}>{t('settings.resourcePack')}</label>
      <div className="flex items-center gap-1">
        <select
          id={id}
          className="ui-input min-w-0 flex-1"
          value={value}
          disabled={saving}
          aria-busy={current === undefined}
          onChange={async (event) => {
            const next = resourcePackSelectionSchema.parse(event.currentTarget.value)
            setSaving(true)
            try {
              await onSave(next)
            } finally {
              setSaving(false)
            }
          }}
        >
          {missing && signedIn && (
            <option value={selection} disabled>
              {t(current ? 'settings.unavailableResourcePack' : 'settings.savedResourcePack')}
            </option>
          )}
          {packs.map((pack) => <option key={pack.id} value={pack.id}>{pack.name}</option>)}
          <option value="none">{t('settings.noResourcePack')}</option>
        </select>
        {current === null && (
          <IconButton label={t('settings.retryResourcePacks')} onClick={() => setAttempt((value) => value + 1)}>
            <RotateCw size={17} strokeWidth={1.8} aria-hidden />
          </IconButton>
        )}
      </div>
    </section>
  )
}
