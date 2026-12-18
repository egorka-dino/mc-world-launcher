const categories: Record<string, string> = {
  adventure: 'Приключения', atmosphere: 'Атмосфера', audio: 'Звук', blocks: 'Блоки',
  bloom: 'Свечение', cartoon: 'Мультяшный стиль', 'colored-lighting': 'Цветное освещение',
  combat: 'Бой', 'core-shaders': 'Встроенные шейдеры', cursed: 'Необычное',
  decoration: 'Декор', economy: 'Экономика', entities: 'Существа', environment: 'Окружение',
  equipment: 'Снаряжение', fantasy: 'Фэнтези', foliage: 'Растительность', fonts: 'Шрифты',
  food: 'Еда', 'game-mechanics': 'Игровые механики', gui: 'Интерфейс', high: 'Высокие требования',
  items: 'Предметы', library: 'Библиотека для модов', locale: 'Переводы', low: 'Низкие требования',
  magic: 'Магия', management: 'Администрирование', medium: 'Средние требования',
  minigame: 'Мини-игры', mobs: 'Мобы', modded: 'Текстуры для модов', models: 'Модели',
  optimization: 'Оптимизация', 'path-tracing': 'Трассировка путей', pbr: 'Физически точные материалы',
  potato: 'Для слабых ПК', realistic: 'Реалистичный стиль', reflections: 'Отражения',
  screenshot: 'Для скриншотов', 'semi-realistic': 'Полуреалистичный стиль', shadows: 'Тени',
  simplistic: 'Упрощённый стиль', social: 'Общение', storage: 'Хранение', technology: 'Технологии',
  themed: 'Тематические', transportation: 'Транспорт', tweaks: 'Небольшие изменения',
  utility: 'Утилиты', 'vanilla-like': 'В стиле оригинала', worldgen: 'Генерация мира',
}

export function catalogCategories(tags: string[]): string[] {
  return tags.flatMap((tag) => {
    if (Object.hasOwn(categories, tag)) return [categories[tag]!]
    return /^\d+x[+-]?$/.test(tag) ? [tag.replace('x', '×')] : []
  })
}
