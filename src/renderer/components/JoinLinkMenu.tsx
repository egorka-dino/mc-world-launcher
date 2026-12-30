import { Link2 } from 'lucide-react'
import { COORDINATOR_URL } from '@shared/friends'
import { joinPageUrl } from '@shared/joinLinks'
import type { JoinLink } from '@shared/joinLinks'
import { t } from '../i18n/t'
import { copyText } from '../lib/copy'
import { ActionMenu, MenuItem } from './ui/ActionMenu'

/** «Скопировать ссылку на вход»: whoever opens the link gets straight into the game on this server. Null — an own server that has no code yet. */
export function CopyJoinLink({ link }: { link: JoinLink | null }) {
  return (
    <MenuItem disabled={!link} onPick={() => { if (link) void copyText(joinPageUrl(link, COORDINATOR_URL), t('join.copied')) }}>
      <Link2 size={16} aria-hidden className="shrink-0" />
      {t(link ? 'join.copy' : 'join.noCode')}
    </MenuItem>
  )
}

/** The menu of a server that has nothing else in it. */
export function JoinLinkMenu({ name, link, compact = true }: { name: string; link: JoinLink | null; compact?: boolean }) {
  return (
    <ActionMenu compact={compact} label={t('friends.actions', { name })}>
      <CopyJoinLink link={link} />
    </ActionMenu>
  )
}
