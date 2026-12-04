# S18: manual acceptance (macOS)

- **Date:** 2026-12-04
- **Machine:** MacBook Pro, Apple M1 Pro, 32 GB, macOS 27.2.1 (26B131), arm64, Node v24.4.1
- **Build under test:** branch `egorka-dino/launcher-plan` after the Lane B merge (`4dfd848`) plus the two fixes found here (`1db70bc`, `2cda38d`); `pnpm dev` (Electron 45.6.1) and the packaged app from `pnpm dist:mac` (`MC-World-Launcher-0.1.0-mac-arm64.dmg`, 129.7 MB, copied from the mounted dmg to a temp folder, unsigned/ad-hoc, started from its binary).
- **Method:** each run used a fresh `--user-data-dir` (so nothing from earlier runs was reused). The real UI was driven through the Chrome DevTools protocol (clicks on real buttons, typing into real inputs, real Escape key); the game was really downloaded from Mojang and really started. Screenshots are the renderer's page captures (`Page.captureScreenshot`, 2× scale) saved in `/tmp/mcwl-acceptance/` (not committed, about 7 MB). macOS Screen Recording is not granted to this session, so window chrome and the Minecraft window itself cannot be captured; the game is evidenced by its own log lines (`Setting user: Steve`, `Sound engine started`) shown in the log drawer, by `ps`, and by the exit code on Stop.
- **Automated suite at this point:** `pnpm typecheck`, `pnpm lint`, `pnpm test` (33 files, 377 tests), `pnpm build` green.

## Checklist (PLAN S18)

| # | Item | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Fresh install: clean data dir, Play screen shows 1.21.1 "Не установлена" | **Pass** (dev and packaged) | `00-first-start.png`, `pkg-01-first-start.png` |
| 2 | Settings open without a nickname; changing memory works (FR-01) | **Pass** (memory 3072 saved with an empty nickname; nickname row shows «—») | `25-settings-without-nickname.png` |
| 3 | Play with an empty nickname opens the dialog; invalid name refused inline with the value kept; valid name saves and the flow continues | **Pass** (button disabled while invalid, error text under the field; after «Сохранить и играть» the install started by itself) | `01-nickname-dialog.png`, `02-nickname-invalid.png`, `03-nickname-valid.png`, `pkg-02-nickname-dialog.png` |
| 4 | Install: progress shows Java then game phases; game reaches running; "Игра запущена"; game log visible in the drawer | **Pass** (Java 100 MB, then "Скачиваем игру · звуки и текстуры" with MB and file counters; running after about 50 s; drawer shows `[INFO] fgo: Setting user: Steve`, `Sound engine started`, `[WARN]` in orange, JVM stderr lines in red) | `04-installing-start.png`, `05-installing-game.png`, `08-running.png`, `09-log-drawer.png`, `10-log-drawer-launcher-tab.png`, packaged: `pkg-03…pkg-06` |
| 5 | Stop returns to "Установлена" | **Pass** (state idle/installed, game process gone, exit code 143) | `11-stopped.png`, `pkg-07-stopped.png` |
| 6 | Second launch: no download, game starts | **Pass** (running after 0.4 s; states seen: launching, running only) | `12-relaunch-no-download.png` |
| 7 | Cancel mid-install shows "Установлена не полностью"; retry completes | **Pass** (cancel at 21 %, then «Доустановить и играть» resumed and finished; resumed progress started at 5 % of the remainder) | `06-cancelled-partial.png`, `07-resumed.png` |
| 8 | Quit and reopen: version, nickname, memory, Java mode, unverified switch, window size/position unchanged | **Pass** (memory 6144, switch on, nickname Steve, Java auto, selected 1.21.1 after restart; window 1111×666 at 123,111 saved on close and restored, checked earlier in S11) | `15-after-restart-play.png`, `16-settings-after-restart.png` |
| 9 | Custom Java: `/bin/ls` → JAVA_INVALID; Java 8 → JAVA_WRONG_VERSION; back to Auto plays | **Pass** at bridge level for `/bin/ls` (`JAVA_INVALID`); Java 8 shown in the UI as banner «Нужна Java 21, а выбрана Java 8» with «Открыть настройки»; Auto then plays. The file picker is a native dialog and could not be driven, so the custom path was set through `settings.update`. | `22-java-wrong-version.png` |
| 10 | No internet: banner, installed version still plays; uninstalled version shows an actionable error | **Pass** with simulated offline (DNS lookups for non-local hosts fail with `ENOTFOUND` in the main process; Wi-Fi itself was not switched off). Installed: banner «Нет интернета. Показываем сохранённые версии.», Play works. Fresh data dir: «Не удалось загрузить список версий / Нужен интернет при первом запуске» with «Повторить». Network error banner during Play («Нет интернета», retry) was produced with the dev `MCWL_FAKE_ERROR=NETWORK_OFFLINE` switch; «Повторить» then played. | `17-offline-installed-banner.png`, `18-offline-installed-plays.png`, `19/20-offline-fresh-*.png`, `21-network-error-banner.png` |
| 11 | Official launcher dir untouched; choosing it as game dir is refused | **Pass**: `~/Library/Application Support/minecraft` exists on this Mac (modified Nov 28, unchanged after all runs); `settings.update` with that dir and with `tlauncher/x` returns `GAME_DIR_FORBIDDEN` and saves nothing. The launcher never wrote there (all runs used temp data dirs). | bridge output |
| 12 | «Скопировать диагностику» output has no token | **Pass**: report contains no `eyJ`, no access token value, no `offline-placeholder`, and no home path | diagnostics head in the run log |
| 13 | Design review (DESIGN §8) | **Partial** (see below) | `23-min-size-800x550.png`, `24-min-size-log-drawer.png` |

### Design review details (item 13)

- Primary path at 1000×650 and 800×550: fine; hero stays visible, play bar columns hold (`23-min-size-800x550.png`).
- States seen in the real UI: not installed, installing (Java and game), cancelled/partial, running, installed, error banner with primary action + «Подробнее» + «Скопировать диагностику» + dismiss, offline banner, nickname dialog, settings, log drawer with both tabs.
- Copy matches DESIGN §6 for everything above (checked by reading the screens); no English strings seen except the log content.
- Real Escape closes the log drawer and the settings screen. Not checked: VoiceOver announcements, a full keyboard-only run, reduced-motion, and the remaining error codes (they are covered by the renderer unit tests with the fake bridge).
- Cosmetic: the account line under the nickname reads «Без входа в аккаунт» even before a nickname exists.

## Defects found and fixed during acceptance

1. **Redaction hid useful data and mangled the launch command** (`1db70bc`). A bare `code` counted as a secret key, so `"code":"CANCELLED"` in the launcher log became `<redacted>`, and `commons-codec-1.16.0.jar:` made the rest of the logged classpath (including the main jar) disappear. Only credential-like codes (`user_code`, `device_code`, `auth_code`, `verification_code`) are redacted now; tests added.
2. **Settings showed «Скачаем при первом запуске» although Java was installed** (`2cda38d`). `java.detect()` only scanned system Javas; it now also reports the launcher's own runtime for the selected version, which the settings screen labels «скачана лаунчером» (the renderer recognises a path containing `/MC World Launcher/runtimes/`; with the temp data dir used here it showed «найдена на компьютере»).
3. `pnpm dev` leaves development output in `out/`, which made the production-bundle test inspect the wrong files; the bundle and build-format tests now always rebuild.

## Not verified

- Windows, Intel Mac, Linux (out of scope for v0.1).
- Opening the packaged app by double-click in Finder and the Gatekeeper «Всё равно открыть» flow (the app was started from its binary, so no quarantine attribute was involved).
- Cancel/resume, persistence and offline in the packaged app (verified in `pnpm dev`; the packaged app was verified for first start, nickname, full install, launch, log drawer, stop).
- A real Wi-Fi-off test, an install interrupted by a real connection loss, a full disk, and the 26.3 version (needs Java 25).
- The native file/folder pickers.
