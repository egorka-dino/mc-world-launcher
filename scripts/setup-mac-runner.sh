#!/usr/bin/env bash
# Ставит этот Mac как раннер GitHub Actions (ярлык my-mac) под вашим обычным пользователем. Без sudo.
#   scripts/setup-mac-runner.sh          установить и запустить
#   scripts/setup-mac-runner.sh remove   остановить и удалить
# Нужны: gh (вы вошли как владелец репозитория), Xcode Command Line Tools. Описание: docs/self-hosted-runner.md
set -euo pipefail

REPO="${MCWL_REPO:-egorka-dino/mc-world-launcher}"
DIR="${MCWL_RUNNER_DIR:-$HOME/actions-runner-mcwl}"
NAME="${MCWL_RUNNER_NAME:-$(scutil --get LocalHostName 2>/dev/null || hostname -s)-mcwl}"
LABEL="my-mac"

say() { printf '\n==> %s\n' "$*"; }
die() { printf 'Ошибка: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "скрипт только для macOS"
[ "$(id -u)" != "0" ] || die "запускайте от своего пользователя, без sudo"
command -v gh >/dev/null || die "не найден gh (brew install gh), затем gh auth login"

if [ "${1:-}" = "remove" ]; then
  [ -d "$DIR" ] || die "$DIR не найден: раннер не установлен"
  say "Останавливаю и удаляю службу launchd"
  (cd "$DIR" && ./svc.sh stop || true; ./svc.sh uninstall || true)
  say "Снимаю раннер с GitHub (нужен токен владельца)"
  token=$(gh api -X POST "repos/$REPO/actions/runners/remove-token" --jq .token)
  (cd "$DIR" && ./config.sh remove --token "$token")
  rm -rf "$DIR"
  say "Готово. Не забудьте: gh variable set USE_MAC_RUNNER --body false --repo $REPO"
  exit 0
fi

[ ! -e "$DIR/.runner" ] || die "раннер уже настроен в $DIR (для переустановки: $0 remove)"
xcode-select -p >/dev/null 2>&1 || die "нет Xcode Command Line Tools: выполните xcode-select --install и повторите"

say "1/4 Проверяю доступ к $REPO (нужны права администратора репозитория)"
[ "$(gh api "repos/$REPO" --jq '.permissions.admin')" = "true" ] || die "gh вошёл не как владелец $REPO"

case "$(uname -m)" in arm64) arch=arm64 ;; x86_64) arch=x64 ;; *) die "неизвестная архитектура $(uname -m)" ;; esac
say "2/4 Скачиваю последнюю версию раннера (osx-$arch) и проверяю SHA-256"
version=$(gh api repos/actions/runner/releases/latest --jq '.tag_name | ltrimstr("v")')
url="https://github.com/actions/runner/releases/download/v$version/actions-runner-osx-$arch-$version.tar.gz"
want=$(gh api repos/actions/runner/releases/latest --jq '.body' | sed -n "s/.*<!-- BEGIN SHA osx-$arch -->\\([0-9a-f]\\{64\\}\\)<!-- END SHA osx-$arch -->.*/\\1/p" | head -1)
[ -n "$want" ] || die "не нашёл контрольную сумму раннера в релизе v$version"
mkdir -p "$DIR"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/runner.tar.gz" "$url"
echo "$want  $tmp/runner.tar.gz" | shasum -a 256 -c - >/dev/null || die "контрольная сумма раннера не совпала"
tar -xzf "$tmp/runner.tar.gz" -C "$DIR"

say "3/4 Регистрирую раннер $NAME с ярлыком $LABEL (токен регистрации живёт 1 час)"
token=$(gh api -X POST "repos/$REPO/actions/runners/registration-token" --jq .token)
(cd "$DIR" && ./config.sh --unattended --url "https://github.com/$REPO" --token "$token" --name "$NAME" --labels "$LABEL" --work _work --replace)

say "4/4 Ставлю службу launchd (LaunchAgent): запускается сама при входе в macOS"
(cd "$DIR" && ./svc.sh install && ./svc.sh start && ./svc.sh status)

cat <<MSG

Готово. Раннер "$NAME" виден в https://github.com/$REPO/settings/actions/runners (Idle).
Включить:  gh variable set USE_MAC_RUNNER --body true  --repo $REPO
Выключить: gh variable set USE_MAC_RUNNER --body false --repo $REPO
Удалить:   $0 remove
Mac не должен спать: Системные настройки > Аккумулятор/Энергия > «Запретить автоматический переход в режим сна» (на питании).
MSG
