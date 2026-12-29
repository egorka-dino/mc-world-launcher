import type { McWorldPlugin } from '@shared/plugins'

const picture = (color: string, w: number, h: number) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${color}"/><circle cx="50%" cy="50%" r="${h / 4}" fill="#ffd76a"/></svg>`)}`

/** The MC World catalog of the UI preview (`?plugins=1`). */
export const samplePlugins: McWorldPlugin[] = [{
  id: 'mcw:spark-friend', name: 'Огонёк', summary: 'Друг, который отвечает в игре.', description: 'Летает рядом и **отвечает** на вопросы.\n\n- помнит, где дом\n- светит ночью',
  side: 'both', stage: 'experimental', icon: picture('#5b3fa8', 64, 64), cover: picture('#24304f', 900, 300),
  gallery: [{ url: picture('#2f5f3a', 640, 360), alt: 'Огонёк в лесу' }, { url: picture('#7a3f2a', 640, 360), alt: 'Огонёк в Нижнем мире' }],
  repository: 'https://github.com/egorka-dino/spark-friend', license: 'MIT', requirements: ['Ключ, который взрослый получает сам'],
  versions: [
    { version: '0.2.0', publishedAt: '2026-12-28T10:00:00Z', changelog: 'Научился светить.' },
    { version: '0.1.0', publishedAt: '2026-12-20T10:00:00Z', changelog: '' },
  ],
}]
