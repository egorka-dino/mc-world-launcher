import logo from '../assets/logo.png'
import { t } from '../i18n/t'

export function TopBar({ preview, mac }: { preview: boolean; mac: boolean }) {
  return (
    <header className={mac ? 'top-bar top-bar-mac' : 'top-bar'}>
      {preview && <span aria-hidden className="preview-traffic"><i /><i /><i /></span>}
      <div className="window-brand"><img alt="" src={logo} />{t('app.brand').toUpperCase()}</div>
      <span className="window-edition">{t('hero.subtitle').toUpperCase()}</span>
    </header>
  )
}
