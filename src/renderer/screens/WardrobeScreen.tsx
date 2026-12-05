import { Shirt } from 'lucide-react'
import type { SessionSummary } from '@shared/session'
import { skinsSupported } from '@shared/skins'
import { DefaultHead, PlayerHead } from '../components/PlayerHead'
import { t } from '../i18n/t'

export function WardrobeScreen({
  session,
  selected,
}: {
  session: SessionSummary | undefined
  selected: string
}) {
  const account = session?.accounts?.find((item) => item.id === session.activeAccountId)
  return (
    <div className="workspace-page">
      <h1>{t('nav.wardrobe')}</h1>
      <div className="wardrobe-grid">
        <section className="workspace-panel wardrobe-preview" aria-label={t('wardrobe.avatar')}>
          <div className="flex items-center gap-2 min-w-0">
            {account ? <PlayerHead nickname={account.nickname} size={28} /> : <DefaultHead size={28} />}
            <strong className="truncate">{session?.nickname ?? t('profile.local')}</strong>
          </div>
          <div className="wardrobe-head">
            {account ? <PlayerHead nickname={account.nickname} size={112} /> : <DefaultHead size={112} />}
          </div>
        </section>
        <section className="wardrobe-details" aria-label={t('wardrobe.skins')}>
          <h2 className="workspace-panel flex items-center gap-2">
            <Shirt size={18} aria-hidden />
            {t('wardrobe.skins')}
          </h2>
          <p className="workspace-state">
            {t(account ? 'wardrobe.siteSkin' : 'wardrobe.defaultSkin')}
            {!skinsSupported(selected) && <small className="block">{t('skins.unsupported')}</small>}
          </p>
        </section>
      </div>
    </div>
  )
}
