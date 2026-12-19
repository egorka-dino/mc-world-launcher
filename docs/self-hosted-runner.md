# Свой Mac как раннер GitHub Actions

Временное решение: macOS-джобы (`check` и `network` в `ci.yml`, `build` в `release.yml`) идут на Mac владельца, а не на облачный `macos-latest`, который часто отменяет джобы из очереди. Windows и ubuntu-джобы не затронуты.

```
repository variable USE_MAC_RUNNER == true  и  это не PR из форка  →  runs-on: [self-hosted, my-mac]
иначе                                                              →  runs-on: macos-latest
```

Условие про форки (`github.event.pull_request.head.repo.full_name == github.repository`) единственное: чужой код из форка не должен запускаться на вашем Mac. Для push, тегов и PR из этого же репозитория Mac используется; для форков сразу облако.

**Форки:** в Settings → Actions → General → Fork pull request workflows должно быть «Require approval for all outside collaborators» (настройка не меняется из кода; проверьте её вручную). Тогда даже при ошибке в условии код форка не стартует без вашего одобрения.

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

Все macOS-джобы снова идут в облако. Если Mac выключен или спит при включённой переменной, джобы ждут в очереди (до 24 часов), поэтому перед выключением Mac выключайте переменную.

## Удалить

```sh
scripts/setup-mac-runner.sh remove
gh variable set USE_MAC_RUNNER --body false --repo egorka-dino/mc-world-launcher
```

## Заметки

- Раннер работает под вашим пользователем: релиз-джоба получает секреты подписи на этом Mac так же, как в облаке; сборка идёт в `~/actions-runner-mcwl/_work`.
- Автовыбор «Mac онлайн и свободен, иначе облако» делается следующим шагом.
