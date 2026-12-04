import type { ReactNode } from 'react'
import art from '../assets/hero.svg'
import { t } from '../i18n/t'

export function Hero({ children }: { children?: ReactNode }) {
  const title = t('hero.title')
  const lastSpace = title.lastIndexOf(' ')
  return (
    <section className="hero">
      <img alt="" src={art} />
      <div className="hero-title">
        <h1>
          {title.slice(0, lastSpace)}
          <br />
          <span className="text-accent">{title.slice(lastSpace + 1)}</span>
        </h1>
        <p>{t('hero.subtitle')}</p>
      </div>
      {children}
    </section>
  )
}
