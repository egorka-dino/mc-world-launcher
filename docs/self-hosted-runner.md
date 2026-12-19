# Свой Mac как раннер GitHub Actions

macOS-джобы (`check` и `network` в `ci.yml`, `build` в `release.yml`) идут на Mac владельца, когда он онлайн и свободен, а иначе на облачном `macos-latest`: ничего не висит в очереди, пока Mac спит, выключен или занят. Windows и ubuntu-джобы не затронуты.

## Как выбирается раннер

Перед macOS-джобами в каждом workflow запускается быстрая джоба `pick-runner` (ubuntu-latest, `scripts/pick-runner.mjs`, тест `tests/unit/pick-runner.test.ts`). Она отдаёт `runs-on` как JSON, а macOS-джобы берут его через `fromJSON(needs.pick-runner.outputs.runs-on)`.

```
USE_MAC_RUNNER == true
  и событие не PR из форка
  и секрет RUNNER_CHECK_TOKEN задан
  и GitHub API (repos/…/actions/runners) показывает раннер с ярлыком my-mac: status online, busy false
        →  runs-on: [self-hosted, my-mac]
любое другое (переменная выкл., форк, нет секрета, ошибка API, пустой ответ, Mac спит/занят)
        →  runs-on: macos-latest
```

- **Релиз (тег `v*`) тоже в облако, если Mac занят.** Релиз не ждёт Mac: занятость = облако везде, правило одно и простое.
- Выбор делается один раз при старте workflow. Если Mac успеет занять другая джоба между проверкой и стартом, джоба подождёт его в очереди (редкий случай; при зависании отмените запуск и перезапустите).
- Условие про форки единственное: чужой код из форка не должен запускаться на вашем Mac. Для форков токен даже не используется.

**Форки:** в Settings → Actions → General → Fork pull request workflows должно быть «Require approval for all outside collaborators» (настройка не меняется из кода; проверьте её вручную).

## Создать токен RUNNER_CHECK_TOKEN (один раз)

Токен нужен только чтобы читать статус раннеров; без него всё идёт в облако.

1. GitHub → Settings (профиля) → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.
2. Имя: `mcwl-runner-check`; срок: на ваше усмотрение (по истечении автовыбор тихо вернётся к облаку, токен надо перевыпустить).
3. Repository access: Only select repositories → `mc-world-launcher`.
4. Permissions → Repository permissions → **Administration: Read-only** (больше ничего).
5. Generate token, скопируйте значение и сохраните секрет (команда спросит значение):

```sh
gh secret set RUNNER_CHECK_TOKEN -R egorka-dino/mc-world-launcher
```

## Включить

```sh
scripts/setup-mac-runner.sh                                   # раннер ставится в ~/actions-runner-mcwl, служба launchd стартует при входе
gh variable set USE_MAC_RUNNER --body true --repo egorka-dino/mc-world-launcher
```

Нужны `gh` (вход как владелец) и Xcode Command Line Tools. Проверка: Settings → Actions → Runners, раннер `…-mcwl` в статусе Idle; следующий запуск CI покажет его в логе джобы (`Runner name`).

## Выключить (раннер остаётся)

```sh
gh variable set USE_MAC_RUNNER --body false --repo egorka-dino/mc-world-launcher
```

Все macOS-джобы снова идут в облако. Спящий или выключенный Mac при включённой переменной не мешает: `pick-runner` увидит его офлайн и выберет облако.

## Удалить

```sh
scripts/setup-mac-runner.sh remove
gh variable set USE_MAC_RUNNER --body false --repo egorka-dino/mc-world-launcher
```

## Заметки

- Раннер работает под вашим пользователем: релиз-джоба получает секреты подписи на этом Mac так же, как в облаке; сборка идёт в `~/actions-runner-mcwl/_work`.
- Секрет `RUNNER_CHECK_TOKEN` не попадает в джобы на Mac: он используется только в `pick-runner` на ubuntu.
