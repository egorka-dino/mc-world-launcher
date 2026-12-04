import { ArrowLeft, List, Settings } from 'lucide-react'
import logo from '../assets/logo.png'
import { t } from '../i18n/t'
import { Button, IconButton } from './ui/Button'

export function TopBar({
  screen,
  onBack,
  onSettings,
  settingsDisabled,
  onLogs,
  preview,
  mac,
}: {
  screen: 'play' | 'settings'
  onBack(): void
  onSettings(): void
  settingsDisabled?: boolean
  onLogs(): void
  preview: boolean
  mac: boolean
}) {
  const modifier = mac ? '⌘' : 'Ctrl+'
  return (
    <header className={`top-bar flex h-14 shrink-0 items-center gap-3 border-b border-border bg-bg/96 pr-4 ${mac ? 'pl-[86px]' : 'pl-4'}`}>
      {preview && (
        <span aria-hidden className="absolute top-[21px] left-4 flex gap-2">
          <i className="size-3 rounded-full bg-[#ff5f57]" />
          <i className="size-3 rounded-full bg-[#febc2e]" />
          <i className="size-3 rounded-full bg-[#28c840]" />
        </span>
      )}
      {screen === 'play' ? (
        <div className="flex flex-1 items-center gap-2.5 font-display text-sm leading-none text-accent">
          <img alt="" src={logo} className="size-7 rounded-sm" />
          {t('app.brand')}
        </div>
      ) : (
        <>
          <Button variant="ghost" onClick={onBack}>
            <ArrowLeft size={18} aria-hidden />
            {t('settings.back')}
          </Button>
          <h1 className="flex-1 text-lg font-semibold">{t('settings.title')}</h1>
        </>
      )}
      <IconButton label={t('top.logs')} shortcut={`${modifier}L`} onClick={onLogs}>
        <List size={20} aria-hidden />
      </IconButton>
      {screen === 'play' && (
        <IconButton label={t('top.settings')} shortcut={`${modifier},`} onClick={onSettings} disabled={settingsDisabled}>
          <Settings size={20} aria-hidden />
        </IconButton>
      )}
    </header>
  )
}
