import { Link2, Send, Share2 } from 'lucide-react'
import { SHARE_ORIGIN } from '@shared/friends'
import { joinPageUrl } from '@shared/joinLinks'
import type { JoinLink } from '@shared/joinLinks'
import { t } from '../i18n/t'
import { copyText } from '../lib/copy'
import { ActionMenu, MenuItem } from './ui/ActionMenu'

/** The link that takes whoever opens it straight into the game on this server. */
export const directUrl = (link: JoinLink): string => joinPageUrl(link, SHARE_ORIGIN)

/** Telegram's own share page: the player chooses the chat there and sends the message themselves. */
const telegramUrl = (url: string, name: string): string => `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(name)}`

/** «Поделиться» of one server: both ways give the same link. An own server is shared by its invitation, any other by the direct link. */
export function ShareMenu({ name, url, compact = true }: { name: string; url: string; compact?: boolean }) {
  return (
    <ActionMenu compact={compact} label={t('share.button')} menuLabel={t('share.menu', { name })} icon={Share2}>
      <MenuItem onPick={() => void copyText(url, t('share.copied'))}>
        <Link2 size={16} aria-hidden className="shrink-0" />
        {t('share.copy')}
      </MenuItem>
      {/* The main process opens it in the browser (the allow-list of window.ts). */}
      <MenuItem onPick={() => void window.open(telegramUrl(url, name), '_blank', 'noopener')}>
        <Send size={16} aria-hidden className="shrink-0" />
        {t('share.telegram')}
      </MenuItem>
    </ActionMenu>
  )
}
