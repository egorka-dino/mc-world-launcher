import { useId, useRef, useState } from 'react'
import type { PublicError } from '@shared/errors'
import { DEFAULT_HOSTED_CONFIG, DIFFICULTIES, GAME_MODES, HOSTED_VERSIONS, MAX_PLAYERS, MIN_PLAYERS, hostedTypes } from '@shared/friends'
import type { FriendsState, HostedConfig, HostedType } from '@shared/friends'
import type { IpcResult } from '@shared/ipc'
import { invoke } from '../bridge'
import { errorCopy, t } from '../i18n/t'
import { Button } from './ui/Button'
import { Input } from './ui/Input'
import { Overlay } from './ui/Overlay'

const EULA_URL = 'https://aka.ms/MinecraftEULA'
export const typeLabel = { paper: t('friends.type.paper'), vanilla: t('friends.type.vanilla'), fabric: t('friends.type.fabric') } as const

/** "Создать сервер" and the settings of an existing one (then version and type are fixed and the EULA was already accepted). */
export function HostedServerDialog({ initial, software, suggestedName, onSubmit, onDismiss }: {
  /** The existing server's settings; undefined when creating. */
  initial?: HostedConfig | undefined
  /** What the existing server runs. */
  software?: HostedType | undefined
  suggestedName: string
  onSubmit(name: string, config: HostedConfig, acceptEula: true): Promise<IpcResult<FriendsState>>
  onDismiss(): void
}) {
  const id = useId()
  const first = useRef<HTMLSelectElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const creating = !initial
  const [config, setConfig] = useState<HostedConfig>(initial ?? DEFAULT_HOSTED_CONFIG)
  const [name, setName] = useState(suggestedName)
  const [eula, setEula] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<PublicError>()
  const set = <K extends keyof HostedConfig>(key: K, value: HostedConfig[K]) => setConfig((c) => ({ ...c, [key]: value }))
  /** Not every version has every type: the choice stays when it can. */
  const setVersion = (version: string) => setConfig((c) => ({ ...c, version, type: c.type === 'fabric' ? c.type : hostedTypes(version)[0]! }))
  const shown = software ?? config.type
  const copy = error && errorCopy(error)

  async function submit() {
    setPending(true)
    setError(undefined)
    const result = await invoke(() => onSubmit(name.trim(), config, true))
    setPending(false)
    if (result.ok) onDismiss()
    else setError(result.error)
  }

  return (
    <Overlay aria-labelledby={id} initialFocus={creating ? nameInput : first} className="w-[440px]" onDismiss={() => { if (!pending) onDismiss() }}>
      <form className="space-y-4 p-5" onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <h2 id={id} className="text-xl font-semibold">{t(creating ? 'friends.newServer' : 'friends.edit')}</h2>
        <div className="grid grid-cols-[7rem_1fr] items-center gap-x-3 gap-y-3 text-sm">
          {creating && (
            <>
              <label htmlFor={`${id}-name`}>{t('friends.name')}</label>
              <Input id={`${id}-name`} ref={nameInput} value={name} maxLength={40} onChange={(e) => setName(e.currentTarget.value)} />
            </>
          )}
          <label htmlFor={`${id}-version`}>{t('friends.version')}</label>
          <select id={`${id}-version`} ref={first} className="ui-input" value={config.version} disabled={!creating} onChange={(e) => setVersion(e.currentTarget.value)}>
            {HOSTED_VERSIONS.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <span id={`${id}-type`}>{t('friends.type')}</span>
          <div role="group" aria-labelledby={`${id}-type`} className="flex gap-1">
            {(creating ? hostedTypes(config.version) : [shown]).map((type) => (
              <Button key={type} aria-pressed={shown === type} disabled={!creating} className="flex-1 whitespace-nowrap px-2 aria-pressed:bg-selected aria-pressed:text-selected-text"
                onClick={() => set('type', type)}>
                {typeLabel[type]}
              </Button>
            ))}
          </div>
          <label htmlFor={`${id}-mode`}>{t('friends.gameMode')}</label>
          <select id={`${id}-mode`} className="ui-input" value={config.gameMode} onChange={(e) => set('gameMode', e.currentTarget.value as HostedConfig['gameMode'])}>
            {GAME_MODES.map((m) => <option key={m} value={m}>{t(`friends.mode.${m}`)}</option>)}
          </select>
          <label htmlFor={`${id}-difficulty`}>{t('friends.difficulty')}</label>
          <select id={`${id}-difficulty`} className="ui-input" value={config.difficulty} onChange={(e) => set('difficulty', e.currentTarget.value as HostedConfig['difficulty'])}>
            {DIFFICULTIES.map((d) => <option key={d} value={d}>{t(`friends.difficulty.${d}`)}</option>)}
          </select>
          <label htmlFor={`${id}-pvp`}>{t('friends.pvp')}</label>
          <input id={`${id}-pvp`} type="checkbox" role="switch" className="size-5 accent-[var(--color-accent)]" checked={config.pvp} onChange={(e) => set('pvp', e.currentTarget.checked)} />
          <label htmlFor={`${id}-max`}>{t('friends.maxPlayers')}</label>
          <input
            id={`${id}-max`}
            type="number"
            className="ui-input w-24"
            min={MIN_PLAYERS}
            max={MAX_PLAYERS}
            value={config.maxPlayers}
            onChange={(e) => set('maxPlayers', Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, Math.round(Number(e.currentTarget.value) || MIN_PLAYERS))))}
          />
        </div>
        {creating && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={eula} onChange={(e) => setEula(e.currentTarget.checked)} />
            <span>
              {t('friends.eula')}{' '}
              <a href={EULA_URL} target="_blank" rel="noreferrer" className="underline">{t('friends.eulaLink')}</a>
            </span>
          </label>
        )}
        {copy && <p role="alert" className="text-sm text-danger-text"><strong>{copy.title}.</strong> {copy.hint}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onDismiss} disabled={pending}>{t('friends.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={pending || (creating && (!eula || !name.trim()))}>{t(creating ? 'friends.create' : 'friends.save')}</Button>
        </div>
      </form>
    </Overlay>
  )
}
