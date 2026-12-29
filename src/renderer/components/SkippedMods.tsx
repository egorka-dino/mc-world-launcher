import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Power, Puzzle, X } from 'lucide-react'
import type { LauncherBridge } from '@shared/ipc'
import type { GameRange, SkippedMod } from '@shared/mods'
import { invoke } from '../bridge'
import { t } from '../i18n/t'
import { AnchoredPopover } from './ui/AnchoredPopover'
import { Button, IconButton } from './ui/Button'

/** `26.3`, `26.4 и новее`: what a file is for. Empty when it is not known. */
export function gamesText(games: readonly GameRange[]): string {
  return games.map(({ from, to, before }) => {
    if (from !== null && from === to) return from
    if (from !== null && to !== null) return `${from}–${to}`
    if (from !== null) return before ? t('skipped.between', { from, before }) : t('skipped.since', { from })
    return to !== null ? t('skipped.until', { to }) : t('skipped.before', { before: before ?? '' })
  }).join(', ')
}

function why({ reason, games, needs }: SkippedMod, version: string): string {
  if (reason === 'off') return t('skipped.off')
  if (reason === 'needs') return needs ? t('skipped.needs', { name: needs }) : t('skipped.notFor', { version })
  return games.length ? t('skipped.for', { games: gamesText(games) }) : t('skipped.notFor', { version })
}

/** `moment` changes with everything that may have changed the mods: the game, the screen, the folder. The window in front is asked about too. */
export function useSkippedMods(bridge: LauncherBridge, version: string, moment: string) {
  const [found, setFound] = useState<{ version: string; mods: SkippedMod[] }>()
  // The latest question wins, whichever answer comes last.
  const latest = useRef<symbol>(undefined)
  const take = useCallback(async (ask: () => ReturnType<LauncherBridge['mods']['skipped']>) => {
    const mine = (latest.current = Symbol()), result = await invoke(ask)
    if (mine === latest.current) setFound({ version, mods: result.ok ? result.value : [] })
  }, [version])
  useEffect(() => {
    const look = () => void take(() => bridge.mods.skipped(version))
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [bridge, version, moment, take])
  return {
    mods: found?.version === version ? found.mods : [],
    turnOn: (key: string) => take(() => bridge.mods.turnOn(version, key)),
  }
}

/** Beside Play: how many of the player's mods the game starts without, and which. Nothing when it takes them all. */
export function SkippedMods({ mods, version, disabled, onTurnOn }: { mods: readonly SkippedMod[]; version: string; disabled: boolean; onTurnOn(key: string): void }) {
  const id = useId(), anchor = useRef<HTMLButtonElement>(null), [open, setOpen] = useState(false)
  if (!mods.length) return null
  const label = t('skipped.label', { count: mods.length })
  const close = (restoreFocus: boolean) => {
    if (restoreFocus) anchor.current?.focus()
    setOpen(false)
  }
  return (
    <>
      <IconButton
        ref={anchor} label={label} tooltip="top" className="skipped-mods" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => (open ? close(true) : setOpen(true))}
      >
        <Puzzle size={18} strokeWidth={1.8} aria-hidden />
        <span className="hosted-addon-count" aria-hidden>{mods.length}</span>
      </IconButton>
      {open && (
        <AnchoredPopover id={id} label={label} anchor={anchor} side="above" onDismiss={close}>
          <div className="popover-heading">
            <h2>{t('skipped.title', { version })}</h2>
            <IconButton label={t('common.close')} onClick={() => close(true)}><X size={17} aria-hidden /></IconButton>
          </div>
          <ul>
            {mods.map((mod) => (
              <li key={mod.key} className="skipped-mod">
                <span className="bottom-label flex-1"><strong title={mod.name}>{mod.name}</strong><small>{why(mod, version)}</small></span>
                {mod.reason === 'off' && (
                  <Button className="px-2 text-[13px]" aria-label={t('catalog.enable', { name: mod.name })} disabled={disabled} onClick={() => onTurnOn(mod.key)}>
                    <Power size={15} aria-hidden />{t('skipped.turnOn')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </AnchoredPopover>
      )}
    </>
  )
}
