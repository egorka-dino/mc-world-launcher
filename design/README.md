# MC World Launcher · Design Handoff Package

Открой `prototype/index.html` из распакованного архива в браузере. Сервер, установка зависимостей, аккаунт и интернет для прототипа не нужны. Для исходного состояния открой новое приватное окно или нажми "Настройки → Тестовые состояния → Сбросить демонстрацию".

Нижняя панель показывает игрового пользователя, сборку, "Играть", папку и "Журнал". Слева находятся пять разделов, справа — серверы. Счётчик игроков открывает список. Клик по терминалу заменяет центр и правую панель журналом. Меню пользователя открывается над его аватаром. Для проверки Google сначала выйди из демонстрационного аккаунта.

| Материал | Где |
|---|---|
| Инструкция для агентов Orca | [AGENTS.md](AGENTS.md) |
| Граница договорённостей и карта экранов | [specification/requirements.md](specification/requirements.md) |
| Дизайн-система и токены | [specification/design-system.md](specification/design-system.md), [tokens.json](tokens.json) |
| Карточки экранов и компонентов | [specification/components.md](specification/components.md) |
| Переходы, валидация и интеграция | [specification/interactions.md](specification/interactions.md) |
| Демонстрационные сценарии | [specification/user-flows.md](specification/user-flows.md) |
| Приёмка и открытые вопросы | [specification/acceptance-criteria.md](specification/acceptance-criteria.md), [specification/open-questions.md](specification/open-questions.md) |
| Эталоны и способ воспроизведения | [screenshots/README.md](screenshots/README.md), [verification/REPORT.md](verification/REPORT.md) |
| Локальные графика, иконки и шрифты | [assets/README.md](assets/README.md) |

Первый референс — [главный экран 1280 × 760](screenshots/01-home.png). Снимки показывают состояние именно этого прототипа. Точный исходный пейзаж и изображение меню из вложения в сохранившейся истории отсутствуют. Новый пейзаж, образцы аватаров и детали без утверждённых размеров обозначены в спецификации как предложения.

Демонстрационные вход, запуск, серверы и импорт используют локальные данные. Журнал и отчёт можно скачать, смена профиля и содержимого сборки сохраняется в хранилище браузера, когда оно доступно. Архив рассчитан на размещение в репозитории лаунчера и реализацию по его архитектуре.
