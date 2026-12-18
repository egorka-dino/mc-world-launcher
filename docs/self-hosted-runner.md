# Свой Mac как раннер GitHub Actions

Mac владельца используется только для macOS-сборки релиза (`build` в `release.yml`) по тегу `v*`. PR и CI (`check`, `network` в `ci.yml`), ручной dry run, Windows и ubuntu-джобы идут в облаке.

```
USE_MAC_RUNNER == true  и  push тега  →  runs-on: [self-hosted, my-mac]
иначе                                    →  runs-on: macos-latest
```

Mac берётся только для `push` тега (`github.event_name == 'push'` и `github.ref_type == 'tag'`): теги создаёт только владелец, поэтому чужой код (PR, форки) на Mac не попадает.

## Включить

```sh
scripts/setup-mac-runner.sh                                   # раннер ставится в ~/actions-runner-mcwl, служба launchd стартует при входе
gh variable set USE_MAC_RUNNER --body true --repo egorka-dino/mc-world-launcher
```

Нужны `gh` (вход как владелец) и Xcode Command Line Tools. Проверка: Settings → Actions → Runners, раннер `…-mcwl` в статусе Idle; следующая релизная сборка покажет его в логе джобы (`Runner name`).

## Выключить (раннер остаётся)

```sh
gh variable set USE_MAC_RUNNER --body false --repo egorka-dino/mc-world-launcher
```

Релизная macOS-сборка снова идёт в облако. Если Mac выключен или спит при включённой переменной, релизная джоба ждёт в очереди (до 24 часов), поэтому перед выключением Mac выключайте переменную.

## Удалить

```sh
scripts/setup-mac-runner.sh remove
gh variable set USE_MAC_RUNNER --body false --repo egorka-dino/mc-world-launcher
```

## Заметки

- Раннер работает под вашим пользователем: релиз-джоба получает секреты подписи на этом Mac так же, как в облаке; сборка идёт в `~/actions-runner-mcwl/_work`.
- Автовыбор «Mac онлайн и свободен, иначе облако» делается следующим шагом.
