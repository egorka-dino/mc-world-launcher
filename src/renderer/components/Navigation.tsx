import { Box, Clock, House, Image, Layers, Settings, Shirt, Users } from 'lucide-react'
import { t } from '../i18n/t'
import { IconButton } from './ui/Button'

const destinations = {
  home: { icon: House, label: 'nav.home' },
  builds: { icon: Layers, label: 'nav.builds' },
  wardrobe: { icon: Shirt, label: 'nav.wardrobe' },
  catalog: { icon: Box, label: 'nav.catalog' },
  friends: { icon: Users, label: 'nav.friends' },
  screenshots: { icon: Image, label: 'nav.screenshots' },
  playtime: { icon: Clock, label: 'nav.playtime' },
  settings: { icon: Settings, label: 'settings.title' },
} as const

export type Destination = keyof typeof destinations

export function Navigation({
  selected,
  waking,
  settingsShortcut,
  onNavigate,
}: {
  selected: Destination | undefined
  waking: boolean
  settingsShortcut?: string | undefined
  onNavigate(destination: Destination): void
}) {
  return (
    <nav className="navigation-rail" aria-label={t('nav.label')}>
      {(Object.keys(destinations) as Destination[]).map((destination) => {
        const { icon: Icon, label } = destinations[destination]
        return (
          <IconButton
            key={destination}
            id={`nav-${destination}`}
            label={t(label)}
            shortcut={destination === 'settings' ? settingsShortcut : undefined}
            aria-current={selected === destination ? 'page' : undefined}
            disabled={destination === 'settings' && waking}
            onClick={() => onNavigate(destination)}
          >
            <Icon size={18} strokeWidth={1.8} aria-hidden />
          </IconButton>
        )
      })}
    </nav>
  )
}
