import { t } from '../i18n/t'

export function Hero({ newYear = false }: { newYear?: boolean } = {}) {
  return (
    <div className={newYear ? 'hero hero-new-year' : 'hero'}>
      {newYear && <div aria-hidden="true" className="new-year-scene" />}
      <div className="hero-title"><h1>{t('app.title')}</h1></div>
    </div>
  )
}
