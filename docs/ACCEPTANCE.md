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

---

# Re-run after the independent review (HEAD of this section: see `git log`)

An independent review of `09d85ce` found 11 defects and some UI points (all fixed, see the commit list in the hand-over). This section repeats the acceptance for what the fixes touch, in the **packaged app** (`pnpm dist:mac` → dmg → copy to a temp folder → run), with fresh screenshots in `/tmp/mcwl-acceptance-2/` (renderer page captures, same method as above). Build: `MC-World-Launcher-0.1.0-mac-arm64.dmg` 129.7 MB, zip 123.8 MB, built from the commit that precedes this documentation commit.

| # | Scenario (packaged app) | Result | Evidence |
| --- | --- | --- | --- |
| R1 | Fresh data dir, nickname, install, **cancel** at game phase, then **resume**, game starts, stop | **Pass**: cancel → «Установлена не полностью» (diagnostics: `install status: partial`); resume continued from the files already on disk (counter started at 7 %), game ran, Stop → idle | `p2-01…p2-06` |
| R2 | **Change the game folder** to a new empty folder, check, restart the app, change back | **Pass**: right after the change the state is «Не установлена» for the new folder (not the old folder's «Установлена»); after quit and reopen the new folder is still saved and the state is still «Не установлена»; changing back shows «Установлена» again. The change was made with `settings.update` (the same call the screen makes); the native folder picker itself was not driven. | `p2-07…p2-11` (07 and 09 are identical on purpose: same state before and after restart) |
| R3 | **Close the launcher while the game runs, reopen it, stop the game** | **Pass**: after the launcher quit, the Java process (pid 8374) was still alive; the reopened launcher showed «Игра запущена» with the same pid and only the «Остановить игру» button; `game.primary()` returned `ALREADY_RUNNING` and no second Java appeared; «Остановить игру» ended the process (no java left) and the state became idle, `running-game.json` was removed | `p2-12…p2-15` (14 and 15 are identical: Stop of a taken-over game completes instantly, so there is no visible "stopping" frame) |
| R4 | **Offline start** with the game installed | **Pass**: with all hostname lookups failing (an injected `getaddrinfo` that returns "not found" for every host but localhost, because `NODE_OPTIONS` is ignored by packaged Electron and `sandbox-exec` breaks Chromium) the version list came from the cache, the banner «Нет интернета. Показываем сохранённые версии.» was shown, Play started the game and Stop ended it | `p2-16`, `p2-17` |
| R5 | **Real download failure classification** (not the dev flag) | **Pass**: with only the metadata hosts resolvable, a fresh install failed in the download phase and the banner said «Нет интернета / Проверь Wi-Fi и нажми «Повторить»» (`NETWORK_OFFLINE` from an `AggregateError`; before the fix this was `DOWNLOAD_FAILED`) | `p2-18` |
| R6 | Cost of the stronger integrity check | Full SHA-1 pass over the 1 GB install: **1.3 s** cold, **60 ms** once the verification time is remembered (`cache/validated.json`) | measured with a script against the installed game |
| R7 | Layout fixes at 800 / 900 / 1000 px | **Pass** (dev app, measured in the page): the play button is exactly 56 px high (one line) for «Установить и играть», «Доустановить и играть», «Играть», «Остановить игру», «Запускаем…», «Отменить», «Повторить»; the settings page has no document-level overflow any more (second scrollbar gone); the nickname hint wraps as «…буквы, / цифры и _» with no lone underscore | `/tmp/mcwl-acceptance/ui-cta-800-longest.png`, `ui-cta-1000-longest.png`, `u-settings-1000.png` |

## Findings of the review and their status

| # | Finding | Status |
| --- | --- | --- |
| 1 | Renderer can make main run an arbitrary file as "Java" | **Fixed**: a custom Java runs only if it came out of the native dialog (approval stored in main, persisted); `java:validate`, resolve, ensure and `settings:update` refuse everything else before running it |
| 2 | Game-folder protection only at save time | **Fixed** with a documented limit: re-checked on every check/install/launch, including first-level symlinks inside the folder; deeper links are not followed |
| 3 | Running game lost after a launcher restart | **Fixed** (R3); limits: no live log for a taken-over game, exit code unknown |
| 4 | Same-size corrupted asset treated as healthy | **Fixed**: full SHA-1 diagnose and repair, logging config and index alias are checked too |
| 5 | Check for the old folder applied to the new one; stale status at Play | **Fixed**: checks are bound to version/folder/Java and repeated; Play re-verifies; `settings:update` of folder/Java/version is refused while busy |
| 6 | Cancel could end in an automatic launch; close dialog | **Fixed**: cancel wins, one close dialog, close waits for the aborted install |
| 7 | Manifest cache race | **Fixed**: one shared load, unique temp file per write |
| 8 | AggregateError hides the cause; Java request without abort signal | **Fixed** (R5) |
| 9 | IPC trusts addresses too broadly | **Fixed**: dev URL ignored when packaged, exact origin / exact file URL, main frame of the main window only |
| 10 | Dead end for unverified versions | **Fixed**: Java requirement from the official version JSON (sha1-checked); hiding unverified versions returns the selection to 1.21.1 |
| 11 | Redaction covers only some formats | **Fixed**: allow-listed launch summary in the log, quoted/escaped formats, a synthetic secret is pushed through every log channel in one test |
| P3 | versions-error banner close, double scrollbar, Java label, empty-nickname hint, dangling underscore, CTA wrapping | **Fixed** (R7); the missing-version-list banner now has no close button instead of a close button that does nothing |
| P3 | Identical screenshots in the first acceptance, no transitions | **Addressed**: R1–R5 are transitions with distinct screenshots; where two files are byte-identical on purpose it is said above |

## Still not verified

Finder double-click and the real Gatekeeper flow, the native file/folder pickers, a real Wi-Fi-off test (simulated here), VoiceOver / full keyboard route / reduced motion, Intel Mac, Windows, Minecraft 26.3, a screenshot of Minecraft's own window (screen recording is not permitted to this session).

---

# Re-run 3: real windows and the first-open flow (HEAD `c2c4580`)

Screen Recording is granted to this session now, so `screencapture` works; screenshots are in `/tmp/mcwl-acceptance-3/` (not committed). The packaged app was rebuilt from `c2c4580` (`pnpm dist:mac`, dmg 129.7 MB). Accessibility is **not** granted to `osascript`/System Events (`osascript is not allowed assistive access`), so nothing could be clicked with a mouse or key event; Finder itself could be driven through Apple events (`tell application "Finder" to open …`). The launcher UI was driven through the Chrome DevTools protocol (`--remote-debugging-port`), the same way as before. Window shots are per window (`screencapture -l`) because a full-screen capture also contained unrelated personal windows.

| # | Scenario | Result | Evidence |
| --- | --- | --- | --- |
| G1 | Packaged app from the dmg, nickname Steve, Играть, Minecraft's own window opens | **Pass**: Java process started, window «Minecraft 1.21.1» (854×508) appeared about 20 s after the click and rendered with real graphics; launcher showed «Игра запущена · идёт 0 мин» and only «Остановить игру» | `30-minecraft-window.png`, `31-launcher-running.png` |
| G2 | Game's main menu | **Partial**: the window shows the Minecraft logo over the panorama with the game's first-run overlay «Welcome to Minecraft! Would you like to enable the Narrator…» (Narrator: OFF, Accessibility Settings, Language, Continue). The menu buttons behind it were not reached because «Continue» needs a click and Accessibility is missing. The overlay is the vanilla first start of a fresh `options.txt`, not a launcher error. | `30-minecraft-window.png` |
| G3 | Stop from the launcher | **Pass**: «Остановить игру» ended the Java process and the game window disappeared within 4 s; launcher back to «Установлена» / «Играть» | `32-launcher-stopped.png` |
| F1 | First open in Finder of the unsigned app (copied from the mounted dmg to a temp folder, quarantine attribute added by hand to imitate a download because `ditto`/`cp` do not set it; opened with Finder's `open`) | **Fail (expected for an unsigned build, but worse than the documented «Всё равно открыть» flow)**: Gatekeeper shows **«"MC World Launcher" is damaged and can't be opened. You should move it to the Bin.»** with buttons «Cancel» / «Move to Bin» only — no «Open Anyway». The app does not start. `codesign --verify --deep --strict` on the app **inside the dmg** reports `code has no resources but signature indicates they must be present`: the bundle carries only the linker-generated ad-hoc signature of the main binary, with no sealed resources, so macOS treats the quarantined bundle as broken. Unquarantined, the same copy runs fine (G1–G3 used it). | `20-gatekeeper-first-open.png` (shows the Orca window behind the dialog) |

## Defect found

- **D1 (release, not fixed here):** the unsigned mac build cannot be opened by a user who downloaded it (quarantine) — Gatekeeper calls it damaged and offers only «Move to Bin». Likely cause: electron-builder skipped signing (`CSC_IDENTITY_AUTO_DISCOVERY=false`), leaving Electron's linker ad-hoc signature that no longer matches the modified bundle. Candidates for the owner: ad-hoc sign the whole bundle after packing (`codesign --force --deep --sign -`, or `mac.identity: "-"` in electron-builder), which should give the usual «cannot verify the developer» dialog with «Open Anyway» in System Settings → Privacy & Security; or document `xattr -cr "/Applications/MC World Launcher.app"` in the install instructions; or sign and notarize with a Developer ID. Not tried in this run.

## Still not verified after this run

The Gatekeeper «Open Anyway» path (blocked by D1), the game's main menu past its first-run overlay, a side-by-side screenshot of launcher and game in one frame (windows were captured separately), the native file/folder pickers, a real Wi-Fi-off test, VoiceOver / full keyboard route / reduced motion, Intel Mac, Windows, Minecraft 26.3.

## D1 fix and re-check (first open of the unsigned build)

- **Fix:** `pnpm dist:mac` now sets `MCWL_ADHOC_SIGN=1`; the electron-builder `afterSign` hook `build/adhoc-sign.cjs` then runs `codesign --force --deep --sign -` on the `.app` and verifies it (`--deep --strict`) before the dmg and zip are built. Without that variable the hook does nothing, so `pnpm dist:mac:signed` and CI (real identity, hardened runtime, notarization) are unchanged; `CSC_IDENTITY_AUTO_DISCOVERY=false` still keeps the local Apple Development identity from being picked up.
- **Check 1, signature:** `codesign --verify --deep --strict -vv` on the `.app` **inside the rebuilt dmg**: «valid on disk» and «satisfies its Designated Requirement» (before: «code has no resources but signature indicates they must be present»).
- **Check 2, Finder first open** (copy from the mounted dmg, quarantine attribute added by hand, opened with Finder's `open`): Gatekeeper now shows **«"MC World Launcher" Not Opened — Apple could not verify "MC World Launcher" is free of malware that may harm your Mac or compromise your privacy.»** with «Done» and «Move to Bin». This is the normal unsigned-app dialog, not «damaged», and matches README step 3. Evidence: `/tmp/mcwl-acceptance-3/40-gatekeeper-adhoc-signed.png` (window-only capture of the dialog). Previous behaviour for comparison: `20-gatekeeper-first-open.png`.
- **Check 3, System Settings → Privacy & Security → Open Anyway, then the app runs:** **not done, manual.** It needs real clicks and a password/Touch ID, and Accessibility is not granted to this session. (An unquarantined copy of the same build was already shown running in G1–G3.)
