# MC World Launcher: plan for v0.2 (macOS: public releases, auto-update, open from the site)

Status: plan, 2026-12-04, written against `main` at `85ca0f9`. Read [ARCHITECTURE.md](ARCHITECTURE.md) (`A§n`), [DESIGN.md](DESIGN.md) (`D§n`) and the v0.1 [PLAN.md](PLAN.md) first; its working rules (§0) still apply unless this file says otherwise. Steps are written for one implementer (a Sonnet worker) going in order, reviewed by Codex after each step. Every step lists the files it **owns**; a step does not edit files outside its list without asking the coordinator.

## 0. Scope

**Target OS: macOS only (owner, 2026-12-04).** Windows and other systems are ported only after the macOS feature set is stable and approved as the first version. The code stays portable as in v0.1 (platform branches only in `src/adapters/**`, `src/main/**` and packaging config; `src/core` and `src/shared` platform-free), but nothing Windows-specific is planned or built in v0.2.

**Distribution: the launcher repo `egorka-dino/mc-world-launcher` becomes public**, and its own GitHub Releases are the download and update source. the release manager flips the visibility with the owner's approval after step P0.

| # | Scope item | Steps |
| --- | --- | --- |
| 0 | Pre-publication check before the repo goes public | P0 |
| 1 | 26.3 verified and default; offline (nickname) login is the intended behaviour, docs say so | V01 |
| 2 | macOS dmg built and published by GitHub Actions on tag / `workflow_dispatch` | V02, V04 |
| 3 | Launcher auto-update from the public Releases | V05, V06, V07 |
| 4 | URL scheme on macOS, and the site button with download fallback | V03, V08 |
| — | Docs, release and acceptance | V09, V10 |

Out of scope: Windows, Linux, Android, iOS; code signing (ad-hoc only, as `pnpm dist:mac` does now); MC World account login (the seam `SessionService.launchSession()` stays); mods; an English UI.

### Problems found while planning (fixed inside the named step)

1. **CI release builds would be "damaged" on a friend's Mac.** `release.yml` runs `electron-builder --mac` without `MCWL_ADHOC_SIGN=1`, so the `afterSign` hook does nothing there and a downloaded copy hits v0.1 defect D1 again (ACCEPTANCE.md, re-run 3). Only `pnpm dist:mac` sets the variable. Fixed in V04.
2. **`JavaSetting.tsx` hard-codes Java 21** for the default version (`probe.major === 21` when `selectedVersion === DEFAULT_VERSION`). With 26.3 (Java 25) as the default it would show the wrong Java. Fixed in V01.
3. **electron-updater cannot update this app on macOS.** Its macOS path goes through Squirrel.Mac, which requires the new bundle to satisfy the running app's code-signing requirement; an ad-hoc signature's requirement is its own hash, so every update is rejected. V05/V06 use a small purpose-built updater instead (decision D3).
4. **A personal e-mail address is the author and committer of every commit** (35 commits, one identity). Once the repo is public it is visible and scrapeable. P0 asks the owner whether to rewrite it (D1).

## 1. Decisions for the owner (the plan is written with the recommended default)

| # | Decision | Options | Recommended default |
| --- | --- | --- | --- |
| **D1** | Personal e-mail in commit history | keep / rewrite all commits to the GitHub no-reply address before flipping | **Rewrite before flipping** (`git filter-repo --mailmap`, then force-push `main` and branches). History is small and nobody has forked it yet; after the flip it cannot be taken back. Also turn on GitHub's "Keep my email addresses private" and "Block command line pushes that expose my email" for the account |
| D2 | License of the public source | none ("all rights reserved", the README says so) / MIT / other | **None for now.** Source is readable but not licensed for reuse; a license can be added later, not taken back |
| D3 | macOS auto-update for the unsigned app | (a) notify and open the download page; (b) in-place update by the launcher itself; (c) buy an Apple Developer ID ($99/yr), sign + notarise, use electron-updater | **(b)**, with (a) as its fallback. (a) means the Gatekeeper "Open Anyway" steps on every update, which kids will not manage; (c) is the clean long-term fix, and the CI signing path stays ready for it |
| D4 | Default version for new installs | 26.3 / 1.21.1 | **26.3** (MC World commands need 1.21.5+). 1.21.1 stays verified; a saved choice is never changed |
| D5 | macOS build shape | one universal dmg / two dmgs (arm64, x64) | **Universal** (~2× size, about 250 MB, but one link and no "which Mac do I have" question; browsers cannot tell Apple Silicon from Intel) |
| D6 | URL scheme name | `mcworld://` / `mcworld-launcher://` | **`mcworld-launcher://`**: `.mcworld` is Minecraft Bedrock's world file type, so the shorter name invites confusion and a clash with other apps. If the owner prefers `mcworld://`, only the constant changes (`SCHEME` in V03, `LAUNCHER_SCHEME_URL` in V08) |
| D7 | What a site link may do | only open/focus the launcher / also pick a version or start the game | **Only open/focus.** A web page must not start a game or change settings; link contents are ignored in v0.2 |
| D8 | Release gate | CI creates a draft and the owner presses Publish / CI publishes | **CI publishes** (changed by the owner on 2026-12-04; the first plan was a draft). Pushing tag `v<version>` publishes the release at once so the update feed sees it immediately. The gate moves into the workflow: it refuses to publish unless the tag equals `package.json` version and every artifact check passed; `workflow_dispatch` is a dry run by default |

## 2. Releases and update feed (public repo)

- Releases of `egorka-dino/mc-world-launcher`, created by `release.yml` with the workflow's own `GITHUB_TOKEN` (`contents: write`); no extra secrets.
- Every release has tag `v<version>` and these assets with **stable names** (no version in the name, so `releases/latest/download/<name>` always means the newest published release):

| Asset | Used by |
| --- | --- |
| `MC-World-Launcher-mac-universal.dmg` | people (site link) |
| `MC-World-Launcher-mac-universal.zip` | the in-place updater (V06) |
| `latest-mac.yml` | the updater: version, file names, size, SHA-512 |
| `SHA256SUMS.txt` | people who want to check a download |

- Feed URL: `https://github.com/egorka-dino/mc-world-launcher/releases/latest/download` (GitHub redirects to its file host; the updater follows redirects). Kept in one constant, `UPDATE_FEED_URL` in `src/shared/release.ts` (V05), and in `electron-builder.yml` `publish` (V02). Moving hosting later (e.g. MC World's Cloudflare R2) = one launcher release that changes the constant plus one site change.
- A release is visible to the updater and the site as soon as CI publishes it (no draft step). Prereleases (tags with `-`) are published as prereleases and are ignored by the updater and the site.

## 3. Order

```
P0 pre-publication check ──► (the release manager flips the repo public with the owner's approval)
V01 26.3 + offline wording
V02 packaging (universal, stable names, scheme, publish) ─► V03 URL scheme ─► V04 release workflow
V05 update service + manual fallback ─► V06 in-place macOS updater ─► V07 update UI
V09 docs ─► V10 release v0.2.0 (CI publishes on the tag) ─► V08 site (MC-World repo) ─► V10 acceptance incl. update 0.2.0 → 0.2.1
```

P0 must finish before the flip; V01–V07 and V09 can be implemented while the repo is still private (releases from V04 then work but are not downloadable without sign-in). V08 needs a published public release, otherwise its links answer 404. One implementer goes P0 → V01 → … → V07 → V09 in order; `package.json`, `src/main/index.ts` and `src/shared/ipc.ts` are touched by several steps, so each step rebases on the previous one.

Rules added for v0.2:

- Every step keeps `pnpm typecheck && pnpm lint && pnpm test && pnpm build` green (CI on `macos-latest`, as today).
- New runtime dependencies are pinned exactly and justified in the step. Allowed: `yaml` and `semver` in V05. Nothing else without asking.
- macOS-only code lives in files named for it (`src/main/update/mac*.ts`, `build/*`); the update service and the deep-link parser are platform-free so a later Windows port adds an adapter, not a rewrite.
- Nothing in a commit may contain personal paths, e-mail addresses, machine names or screenshots of personal windows (P0 sets the rule, it stays).

---

## P0. Pre-publication check (before the repo is made public)

- **Depends on:** nothing. **Done before** the release manager flips visibility; the release manager flips only with the owner's approval of the P0 report.
- **Owns:** `README.md`, `docs/ACCEPTANCE.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN.md`, `docs/PLAN.md`, `docs/SPIKE.md`, `spec.md` (redactions only), `.gitignore`, new `.gitleaks.toml` (only if allow-listing is needed), new `docs/PUBLISHING.md` (the checklist and its result, without repeating any found personal data).
- **Do:**
  1. **Secrets in all history:** run `gitleaks git --log-opts="--all" --redact -v` (pinned release, e.g. via Homebrew or its Docker image) and `trufflehog git file://. --results=verified,unknown`; additionally `git log --all -p | grep -nE 'eyJ[A-Za-z0-9_-]{10,}\.|ghp_|github_pat_|xox[bp]-|AKIA|BEGIN (RSA|OPENSSH|EC) PRIVATE KEY|CSC_|APPLE_APP_SPECIFIC'` (expected: only workflow references to secret *names*). Any real secret: stop, tell the owner, rotate it; it must be removed from history before the flip.
  2. **Personal data in the current tree:** `git grep -nIiE '/Users/|/home/|/private/tmp|/tmp/mcwl|@gmail|@aristek|MacBook|M1 Pro|orca|chat-scratch'` plus a read-through of `README.md`, `spec.md` and every `docs/*.md`. Known hits on 2026-12-04: local user paths and `/tmp/mcwl-acceptance*` screenshot paths and the test machine's model in `docs/ACCEPTANCE.md`; local paths in `README.md`, `docs/ARCHITECTURE.md`, `docs/DESIGN.md`, `docs/PLAN.md`; a match in `src/shared/session.ts` (check it is only the word in a comment). Replace home paths with `~`, drop machine model/serial-like details, keep the technical content. Owner first names in docs ("the owner's decision") are the owner's call; default keep (they explain who decided what), ask him in the report.
  3. **Personal data in history:** commit author/committer names and e-mails (`git log --all --format='%an %ae %cn %ce' | sort -u`): one personal e-mail on all commits → D1; commit messages (`git log --all --format=%B`): grep as in step 2; files that ever existed (`git log --all --diff-filter=A --name-only --format= | sort -u`): on 2026-12-04 there are no deleted files and no images except `resources/icon.*`, so no stray screenshots in history. If D1 = rewrite: `git filter-repo --mailmap <file>` in a fresh clone, verify `git log` shows only the no-reply address, then the owner and release manager force-pushes all branches and tags; every existing worktree/clone must be re-cloned afterwards (Orca worktrees included).
  4. **Third-party content:** no Mojang files are bundled (A§6.3); `resources/icon.*` is the MC World logo (already public on the site); the `patches/@xmcl__unzip` patch is MIT-licensed upstream code: keep the upstream license header if the patch file copies code.
  5. **Repository settings to apply at the flip** (listed in `PUBLISHING.md` for the release manager): Actions → "Require approval for all outside collaborators" for fork PRs; default `GITHUB_TOKEN` permission read-only (workflows ask for `contents: write` explicitly); a tag ruleset so only maintainers can create `v*` tags (tags trigger releases); branch protection on `main` (CI must pass); secret scanning and push protection on; Dependabot alerts on; no repository secrets beyond optional Apple signing ones.
  6. **License (D2):** default no LICENSE file; README gets one line «Исходный код открыт для просмотра; лицензия на использование не выдаётся.» unless the owner chooses one.
- **Acceptance:** gitleaks and trufflehog report no findings (or only documented false positives in `.gitleaks.toml`); the step-2 grep has no hits in the tree; `PUBLISHING.md` lists every check with result and the pending decisions D1/D2; the owner approves; after the flip, an anonymous `curl -sI https://github.com/egorka-dino/mc-world-launcher` answers 200.
- **Verify:** re-run the commands in a fresh clone of the pushed `main` (and after a D1 rewrite, of the rewritten history).

## V01. 26.3 verified and default; nickname login is the product

- **Depends on:** nothing (may run in parallel with P0; P0 owns the doc redactions, V01 only the wording below; whoever lands second rebases).
- **Owns:** `src/shared/versions.ts`, `src/renderer/components/settings/JavaSetting.tsx`, `src/core/services/SettingsService.ts` (comment/fallback only), their tests (`tests/unit/version-service.test.ts`, `tests/unit/settings-service.test.ts`, `tests/unit/settings-schema.test.ts`, the JavaSetting test under `tests/unit/renderer/`), `tests/integration/version-manifest.network.test.ts`, `README.md` (version and offline wording), `docs/KNOWN_LIMITATIONS.md`, `docs/TROUBLESHOOTING.md` (lines naming a version or Java 21).
- **Do:**
  1. `SUPPORTED_VERSIONS = ['26.3', '1.21.1']`, `DEFAULT_VERSION = '26.3'` (D4). Add `VERIFIED_JAVA_MAJOR: Readonly<Record<string, number>> = { '26.3': 25, '1.21.1': 21 }` with a comment that it is display-only (the real requirement still comes from the version JSON).
  2. `JavaSetting.tsx`: replace the hard-coded `21` and the `selectedVersion !== DEFAULT_VERSION` guard with `VERIFIED_JAVA_MAJOR[selectedVersion]` (unknown version → `undefined`, as today for non-default versions).
  3. Settings: a saved `selectedVersion` is never rewritten because the default changed (a player on 1.21.1 stays there). The "hide unverified versions" fallback keeps returning `DEFAULT_VERSION`, now 26.3; update the test that expects 1.21.1.
  4. Network test: Mojang's Java runtime manifest has the component named by the 26.3 version JSON (`java-runtime-epsilon` at the time of writing) for `mac-os-arm64` and `mac-os`.
  5. Docs: README → «Проверенные версии игры: 26.3 и 1.21.1»; the first-run size re-measured for 26.3 (game + Java 25) and the `DISK_FULL` copy updated if the number changes. KNOWN_LIMITATIONS: replace the 1.21.1 bullet; rewrite the offline bullet as a product statement: «Вход по нику, без аккаунта Microsoft: лаунчер сделан для тех, у кого нет аккаунта Microsoft. Поэтому…» (keep the consequences: online-mode servers reject, no skins, UUID from the nickname; mention that an MC World account login is planned) and delete «Это отступление от пунктов спецификации…». README's account note gets the same framing. Do not edit `spec.md` (historical brief). ARCHITECTURE/DESIGN were already updated by the planning commit.
- **Acceptance:** fresh data dir shows 26.3 selected and «Не установлена»; a data dir with `selectedVersion: '1.21.1'` keeps 1.21.1; Settings → Java on 26.3 never says Java 21; `pnpm test:network` passes the runtime check; `git grep -niE 'deviat|отступлен' -- README.md docs/KNOWN_LIMITATIONS.md docs/ARCHITECTURE.md` finds nothing about the session.
- **Verify:** unit tests; `pnpm test:network`; one `pnpm dev` run with a fresh `--user-data-dir`: 26.3 installs and starts (the owner already verified the game itself).

## V02. Packaging for v0.2 (universal, stable names, scheme, feed)

- **Depends on:** V01.
- **Owns:** `electron-builder.yml`, `package.json` (scripts, `version`), `build/adhoc-sign.cjs`, new `tests/unit/build-config.test.ts`.
- **Do:**
  1. `package.json` `version` → `0.2.0`. `dist:mac`, `dist:mac:dir`, `dist:mac:signed` build `--universal` (D5); `dist:mac` and `dist:mac:dir` keep `MCWL_ADHOC_SIGN=1 CSC_IDENTITY_AUTO_DISCOVERY=false`.
  2. `electron-builder.yml`:
     - `artifactName: MC-World-Launcher-${os}-${arch}.${ext}` → exactly the names in §2.
     - `mac.target`: `dmg` and `zip`, `arch: universal`. Keep hardened runtime, entitlements, `afterSign`.
     - `protocols: [{ name: MC World Launcher, schemes: [mcworld-launcher] }]` (D6) → `CFBundleURLTypes` in `Info.plist`.
     - `publish: { provider: generic, url: https://github.com/egorka-dino/mc-world-launcher/releases/latest/download }`. electron-builder then writes `latest-mac.yml` into `dist/` even with `--publish never`; CI uploads it (V04). (If it does not, generate it in V04 with the same fields: `version`, `files[{url, sha512, size}]`, `path`, `sha512`, `releaseDate`.)
  3. `adhoc-sign.cjs`: confirm the hook runs on the final universal `.app` (log the path it signs) and is harmless on the intermediate per-arch apps electron-builder builds before merging.
  4. `build-config.test.ts` parses `electron-builder.yml` and asserts the scheme, the stable artifact name, `arch: universal`, and that `publish.url` equals `UPDATE_FEED_URL` (until V05 adds the constant, compare with the literal and leave a TODO that V05 removes).
- **Acceptance:** `pnpm dist:mac` produces `dist/MC-World-Launcher-mac-universal.dmg`, `.zip` and `latest-mac.yml`; `lipo -archs "<app>/Contents/MacOS/MC World Launcher"` prints `x86_64 arm64`; `codesign --verify --deep --strict -vv` passes on the app **inside the dmg**; `plutil -p <app>/Contents/Info.plist` shows `CFBundleURLSchemes => [mcworld-launcher]`; `<app>/Contents/Resources/app-update.yml` exists with the feed URL.
- **Verify:** the commands above on this Mac.

## V03. Open the launcher from a link (`mcworld-launcher://`)

- **Depends on:** V02.
- **Owns:** new `src/main/deepLink.ts`, `src/main/index.ts` (deep-link wiring), new `tests/unit/deep-link.test.ts`.
- **Do:**
  1. `deepLink.ts` (platform-free) exports `SCHEME = 'mcworld-launcher'` and `parseDeepLink(raw: string): { action: 'open' } | null`: accept only `mcworld-launcher:` URLs up to 2,048 characters; any host/path/query maps to `{ action: 'open' }` in v0.2 (D7); anything else → `null`.
  2. Registration on macOS comes from `Info.plist` (V02); no runtime registration call. In `pnpm dev` nothing is registered.
  3. `app.on('open-url', (event, url) => { event.preventDefault(); … })` registered at module top level, **before** `app.whenReady()` (macOS delivers the URL that launched the app before `ready`). If the window does not exist yet, remember that a link arrived and handle it when the window opens; otherwise show, restore if minimised, and focus the main window (create it if it was closed while the app stayed alive).
  4. Log `deep link received` with `{ action }` only. The raw URL never reaches the renderer, IPC, navigation, `shell.openExternal` or the log.
- **Acceptance:** parser tests (valid, other scheme, `javascript:`, empty, 10 kB input); packaged app copied to `/Applications`: `open 'mcworld-launcher://open'` starts the launcher when it is not running and focuses the existing window when it is (one process, one window, `deep link received` in `launcher.log` both times); with the game running the link only focuses the launcher.
- **Verify:** `pnpm dist:mac:dir`, copy to `/Applications` (Launch Services registers schemes of apps it has seen), run the `open` commands, read `launcher.log`.

## V04. Release workflow (tag / dispatch → published release with the macOS build)

- **Depends on:** V02, V03.
- **Owns:** `.github/workflows/release.yml`.
- **Do:**
  1. Triggers: `push` of tags `v*`, and `workflow_dispatch` with boolean input `dry_run` (default `true`: build and upload workflow artifacts, create no release; used to test from a branch).
  2. Job `build` (`macos-latest`): verify the tag (or for dispatch, `package.json` version) equals `package.json` `version`; install; `typecheck`, `lint`, `test`; the existing "Configure signing (optional)" step, extended: when `CSC_LINK` is empty it also writes `MCWL_ADHOC_SIGN=1` to `$GITHUB_ENV` (**fixes problem 1**). Then `pnpm build && pnpm exec electron-builder --mac --universal --publish never`. Check: mount the dmg (`hdiutil attach -nobrowse -readonly`), `codesign --verify --deep --strict` on its app, `lipo -archs` has both, `CFBundleShortVersionString` equals the version; check that the `url`/`path` entries in `latest-mac.yml` name files that exist. Write `SHA256SUMS.txt`. Upload the four §2 files as a workflow artifact.
  3. Job `release` (`ubuntu-latest`, needs `build`, skipped when `dry_run`): `permissions: contents: write` on this job only; `gh release create "$TAG" --latest --title "MC World Launcher $TAG" --generate-notes` with the four files (D8, published at once). Before it, a guard step refuses to publish unless the tag equals `package.json` version, the pushed ref is that tag (a manual publish is only allowed from `main`), `latest-mac.yml` has that version, all four assets exist and are non-empty, and no release with that tag exists yet; the job `needs: build`, so a failed artifact check also stops it. Workflow-level permissions `contents: read`.
  4. Remove the old two-architecture matrix.
- **Acceptance:** a `workflow_dispatch` dry run from the branch is green and its artifact contains exactly the §2 files; pushing tag `v0.2.0` publishes a release with those files; once the repo is public, the dmg downloaded **with a browser** shows the normal "Apple could not verify…" dialog (not "damaged"), and README's "Open Anyway" steps open it.
- **Verify:** Actions runs; `gh release view v0.2.0`; Gatekeeper check on a Mac (an agent with Screen Recording as in ACCEPTANCE re-run 3, the owner for the clicks that need a password).

## V05. Update service and the fallback ("download it again") updater

- **Depends on:** V02.
- **Owns:** new `src/shared/release.ts` (`UPDATE_FEED_URL`, `DOWNLOAD_PAGE_URL = 'https://mc-world.egorka.fun/launcher'`, `RELEASES_PAGE_URL`), new `src/shared/update.ts`, `src/shared/ipc.ts` (additive), `src/preload/bridge.ts` (additive), new `src/main/update/UpdateService.ts`, new `src/main/update/feed.ts`, new `src/main/update/manualUpdater.ts`, `src/main/index.ts` and `src/main/ipc.ts` (additive wiring), `src/core/services/DiagnosticsService.ts` (one report line), `src/renderer/dev/fakeBridge.ts` (fake update states), `package.json` + lockfile (`yaml`, `semver`, exact versions), tests `tests/unit/update-service.test.ts`, `tests/unit/update-feed.test.ts`, `ipc-schemas.test.ts`, `ipc-handlers.test.ts`, `build-config.test.ts` (drop the V02 TODO).
- **Do:**
  1. Types (`src/shared/update.ts`):
     ```ts
     export type UpdateState =
       | { kind: 'idle' }                                   // nothing known yet, or up to date
       | { kind: 'checking' }
       | { kind: 'downloading'; version: string; percent: number }
       | { kind: 'ready'; version: string; canApplyNow: boolean }   // downloaded and verified
       | { kind: 'manual'; version: string; url: string }   // newer version exists; this install cannot update itself
       | { kind: 'error'; code: 'UPDATE_CHECK_FAILED' | 'UPDATE_DOWNLOAD_FAILED' | 'UPDATE_APPLY_FAILED' }
     ```
     IPC: invoke `update:state` → `UpdateState`, `update:check` → `void`, `update:apply` → `void`; push `update:state`. Payload-free, Zod-validated like every channel. Update errors are **not** `GameState` errors: they never block Play and never use the error banner.
  2. `feed.ts`: GET `${UPDATE_FEED_URL}/latest-mac.yml` from the main process (15 s timeout, follows redirects), parse with `yaml`, validate with Zod (`version`, `files[].url`, `files[].sha512`, `files[].size`, `releaseDate`); newer only if `semver.gt(remote, app.getVersion())` and `remote` has no prerelease tag.
  3. `UpdateService` (platform-free logic, main process): runs only when `app.isPackaged`; first check 15 s after start, then every 4 h; `update:check` forces one; a failed check → `error{UPDATE_CHECK_FAILED}`, retried at the next interval, logged without URLs' query strings. It delegates download/apply to a `PlatformUpdater` interface (`download(entry, onProgress, signal)`, `apply({ relaunch })`, `canUpdateInPlace()`); `manualUpdater` (this step) says `canUpdateInPlace() = false`, so a newer version yields `manual{version, url: DOWNLOAD_PAGE_URL}`. `canApplyNow` = the game controller is not `installing`/`launching`/`stopping` (a running game is fine: separate process, adopted after restart, A§6.5).
  4. Diagnostics report gains `Launcher update: <kind> <version?>`.
- **Acceptance:** unit tests with a fake HTTP and fake `PlatformUpdater` cover: newer / same / older / prerelease versions, malformed yml, network failure, the 4 h timer, `canApplyNow` against every controller state, nothing runs when not packaged; IPC schema tests for the three channels.
- **Verify:** `pnpm test`; `pnpm dev:ui` shows the fake states once V07 lands.

## V06. In-place macOS updater for the ad-hoc signed app (D3 b)

- **Depends on:** V05.
- **Owns:** new `src/main/update/macZipUpdater.ts`, new `build/mac-apply-update.sh` (shipped through `extraResources`; the one line this step may add to `electron-builder.yml`), tests `tests/unit/mac-updater.test.ts`, `tests/integration/mac-apply-update.test.ts`.
- **Do:**
  1. **Can this copy update itself?** The bundle is the `.app` containing `process.execPath`. In place only if: its path does not contain `/AppTranslocation/` (started from Downloads without moving), is not under `/Volumes/` (started from the dmg), and both the bundle and its parent folder are writable (`fs.access(W_OK)`). Otherwise `UpdateService` falls back to `manual` (the UI says to download it again from the site).
  2. **Download:** the `.zip` entry from `latest-mac.yml` to `<userData>/updates/<version>/update.zip` with progress and the abort signal; verify size and SHA-512 (base64, as in the yml); on mismatch delete and report `UPDATE_DOWNLOAD_FAILED`. Extract with `/usr/bin/ditto -x -k`. Check the extracted bundle: `codesign --verify --deep --strict` succeeds, `CFBundleIdentifier` = `fun.egorka.mcworld.launcher`, `CFBundleShortVersionString` = the expected version (`/usr/bin/plutil -extract … raw`), `lipo -archs` of the main binary contains the current architecture. All `execFile`, fixed argument lists, no shell strings. Then `ready`.
  3. **Apply** (`update:apply` → relaunch; or on `before-quit` when `ready` → no relaunch): copy the script to `<userData>/updates/apply.sh`, spawn `/bin/sh apply.sh <pid> <currentApp> <newApp> <backupDir> <logFile> <relaunch>` detached with `stdio: 'ignore'`, `unref()`, then quit. The script waits up to 30 s for the pid to exit; moves the current bundle to `<userData>/updates/previous/`; moves (or `ditto`-copies across volumes) the new bundle to the old path; on any failure moves the old one back; `open`s the app when relaunch was requested; logs each step to `<userData>/logs/update.log`.
  4. **After restart:** if `<userData>/updates/previous/` exists and the running version is the one last applied, delete it and the downloaded files; log `update applied <from> → <to>`. If the running version is the old one (rollback happened), keep the log, show `error{UPDATE_APPLY_FAILED}` in Settings, and do not retry the same version automatically more than once.
  5. The launcher never calls `xattr` and never removes quarantine from anything: a file downloaded by the launcher's own process and extracted with `ditto` is not quarantined in the first place (this is also how Squirrel-based updaters behave). Trust comes from HTTPS to the release feed, the SHA-512 in `latest-mac.yml`, and the bundle id/version checks.
- **Acceptance:** unit tests for every "cannot update in place" condition, hash mismatch, wrong bundle id, wrong version, missing architecture; integration test (macOS CI): two fake `.app` folders, run the script with a dummy pid, assert the swap, and assert rollback when the move of the new bundle is forced to fail. The real update 0.2.0 → 0.2.1 is checked in V10.
- **Verify:** `pnpm test` on macOS; V10.

## V07. Update UI

- **Depends on:** V05 (V06 for real data; the UI is the same).
- **Owns:** new `src/renderer/components/UpdateBanner.tsx`, `src/renderer/hooks/useLauncher.ts` (subscribe to `update:state`), `src/renderer/screens/PlayScreen.tsx` (banner slot), `src/renderer/screens/SettingsScreen.tsx` (Лаунчер row), `src/renderer/i18n/ru.ts` (keys of D§6.4), `src/renderer/dev/fakeBridge.ts` (state switcher entries), renderer tests.
- **Do:** implement D§5.9 and the copy in D§6.4 exactly. One banner at a time, priority error → offline → update. "Перезапустить и обновить" is disabled with the `update.busy` hint when `canApplyNow` is false. The `manual` button opens `DOWNLOAD_PAGE_URL` through the existing allow-listed `shell.openExternal` path (`mc-world.egorka.fun` is already allowed).
- **Acceptance:** every `UpdateState` reachable in `pnpm dev:ui` and covered by a renderer test; the banner is `role="status"`; keyboard rules of D§5.8 hold; the play bar layout is unchanged at 800 × 550.
- **Verify:** renderer tests; screenshots of each state from `pnpm dev:ui` in the PR.

## V08. Site: the MC-Launcher button opens the launcher or offers the download (MC-World repo)

Separate repository `egorka-dino/MC-World` (https://mc-world.egorka.fun/), separate worker. Start from the current `origin/main`. Follow that repo's `AGENTS.md` (trunk-based, merge to `main`, release through its GitHub Actions deploy, check the `/api/health` SHA). **Prerequisite:** v0.2.0 is published in the now-public launcher repo, so every link below answers 200.

Current state (origin/main `9e777e1`): `app/components/LauncherPrototype.tsx` renders the pixel-landscape button «MC-Launcher» in the home hero (`app/page.tsx`, inside `.site-hero__text` after the action buttons); a click only shows «Лаунчер Minecraft ещё в разработке.»; its styles are the `.launcher-prototype*` block in `app/styles/site.css` (about lines 81–125).

Button states and copy are specified in D§9; this step implements them.

- **Owns (MC-World):** `app/launcher/platforms.ts` (new: platform detection + the supported list), `app/launcher/downloads.ts` (new), `app/components/LauncherButton.tsx` (new; `LauncherPrototype.tsx` is deleted), `app/launcher/page.tsx` (new route `/launcher`), `app/launcher/LauncherDownload.tsx` (new client component), `app/styles/site.css` (the launcher block), `app/page.tsx` (import + one news entry), `tests/launcher-platforms.test.mjs` and `tests/launcher-page.test.mjs` (new, in the repo's `node --test` style).
- **`app/launcher/platforms.ts`** — the one config for "where can the launcher run", reused later by any other launcher action on the site (e.g. a future «Зайти на сервер»):
  ```ts
  export type Platform = "mac" | "windows" | "linux" | "android" | "ios" | "unknown";
  /** Platforms with a launcher build. Enabling Windows later = add "windows" here (and its file in downloads.ts). */
  export const LAUNCHER_PLATFORMS: readonly Platform[] = ["mac"];
  export function detectPlatform(nav: Pick<Navigator, "userAgent" | "maxTouchPoints"> & { userAgentData?: { platform?: string; mobile?: boolean } }): Platform;
  export const isLauncherSupported = (p: Platform): boolean => LAUNCHER_PLATFORMS.includes(p);
  ```
  `detectPlatform` order (pure function, unit-tested with real UA strings):
  1. `userAgentData.platform` when present (Chromium): `macOS` → `mac`, `Windows` → `windows`, `Android` → `android`, `Linux`/`Chrome OS` → `linux`; `mobile: true` → `android`.
  2. UA `/iPhone|iPad|iPod/` → `ios`; UA `/Android/` → `android`.
  3. **iPadOS trap:** UA contains `Macintosh` and `maxTouchPoints > 1` → `ios` (iPad Safari reports a Mac user agent; real Macs report 0, Macs with touch screens do not exist).
  4. UA `Macintosh`/`Mac OS X` → `mac`; `Windows` → `windows`; `Linux`/`X11`/`CrOS` → `linux`; else `unknown` (treated as unsupported).
  There is no attempt to tell Apple Silicon from Intel: browsers do not expose it reliably, so the launcher ships one universal dmg (D5) that runs on both.
- **`app/launcher/downloads.ts`** — the only place with hosting details:
  ```ts
  export const LAUNCHER_SCHEME_URL = "mcworld-launcher://open"; // D6; one-line change if the owner picks mcworld://
  export const LAUNCHER_DOWNLOADS: Partial<Record<Platform, { url: string; label: string; note: string }>> = {
    mac: {
      url: "https://github.com/egorka-dino/mc-world-launcher/releases/latest/download/MC-World-Launcher-mac-universal.dmg",
      label: "Скачать для Mac",
      note: "Apple Silicon и Intel",
    },
  };
  export const LAUNCHER_RELEASES_URL = "https://github.com/egorka-dino/mc-world-launcher/releases";
  ```
  A unit test asserts every platform in `LAUNCHER_PLATFORMS` has an entry in `LAUNCHER_DOWNLOADS`.
- **`LauncherButton.tsx`** (client component; same pixel-landscape markup as today, classes renamed `.launcher-button*`):
  1. Detect the platform in a mount effect. Until it is known (server render and the first client frame) the button renders in the **checking** state of D§9 (looks normal, `aria-busy="true"`, a click is ignored), so no visitor ever sees an active button flip to disabled after clicking.
  2. **Supported platform** (`isLauncherSupported`): active button. Click: status «Открываем лаунчер…»; listen once for `blur`, `visibilitychange` (hidden) and `pagehide`; set `window.location.href = LAUNCHER_SCHEME_URL`; after 1,500 ms remove the listeners. If one fired (an app took the link, or the browser showed "Open MC World Launcher?"): status «Если лаунчер не открылся, [скачай его](/launcher).» If none fired: the fallback panel under the button: «Лаунчер ещё не установлен? Скачай его:» with a primary link to the platform's `LAUNCHER_DOWNLOADS` URL and a secondary link «Как установить» → `/launcher`. A small permanent link «Скачать лаунчер» → `/launcher` sits under the button.
  3. **Unsupported platform** (Windows, Linux, Android, iOS/iPadOS, unknown): the button is rendered `disabled` (real `disabled` attribute, dimmed, no glow, no hover lift) with the note from D§9 for that platform under it, linked by `aria-describedby`; a small link «Подробнее» → `/launcher`. No scheme attempt, no download link.
  4. Never navigate away automatically; the status line keeps `role="status"`.
  Browser behaviour to accept on a Mac: Safari shows "Safari can't open the page" when no app owns the scheme (the fallback panel still appears after it); Chrome shows a confirmation prompt the first time, which counts as "opened" because the page loses focus.
- **`/launcher` page:** H1 «MC World Launcher»; one line on what it is («Лаунчер Minecraft: Java Edition для Mac. Вход по нику, аккаунт Microsoft не нужен.»); download button from `LAUNCHER_DOWNLOADS.mac` («Скачать для Mac», note «Apple Silicon и Intel»); install steps (open the dmg, drag into «Программы», first open → «Готово» → «Системные настройки» → «Конфиденциальность и безопасность» → «Всё равно открыть», then «Открыть»); «Нужен интернет: при первом запуске скачается около 1 ГБ»; «Лаунчер обновляется сам»; «Windows — позже»; link «Все версии» → `LAUNCHER_RELEASES_URL`. Visitors on an unsupported platform see the same page with that platform's D§9 note at the top and the download button still visible but labelled «Скачать для Mac» (a parent may be reading on a phone and install later on the Mac); `LauncherDownload.tsx` decides the note client-side with `detectPlatform`. Metadata title «MC World Launcher — скачать».
- **`app/page.tsx`:** import `LauncherButton` instead of `LauncherPrototype`; add a news entry at the top: `{ tag: "Лаунчер", text: <>Вышел MC World Launcher для Mac: нажми MC-Launcher на главной или <a href="/launcher">скачай его</a>.</> }`.
- **Tests:** `tests/launcher-platforms.test.mjs`: `detectPlatform` on real UA strings for macOS Safari/Chrome/Firefox (Apple Silicon and Intel give the same UA → `mac`), iPadOS Safari with `maxTouchPoints: 5` → `ios`, iPhone, Android Chrome (with and without `userAgentData`), Windows Chrome/Edge/Firefox, Linux, ChromeOS, empty UA → `unknown`; every supported platform has a download. `tests/launcher-page.test.mjs` (after the repo's normal build): `/launcher` returns 200 and contains the mac download URL exactly; the home page contains the «MC-Launcher» button and a link to `/launcher`; «ещё в разработке» no longer appears for the launcher.
- **Acceptance:** on a Mac with the launcher in `/Applications`, Safari and Chrome open it from the button (after the browser's prompt); without it, the panel with a working dmg link appears; on Windows, Linux, an iPhone, an Android phone and an **iPad** the button is disabled with the right note and nothing tries the scheme; adding `"windows"` to `LAUNCHER_PLATFORMS` (and a download entry) in a scratch branch makes the Windows button active with no other change (checked once, not merged); `curl -sIL <mac download URL>` ends in 200 with the size of the release asset; production `/api/health` shows the released SHA.
- **Verify:** MC-World's test suite; manual click-through on a Mac in Safari and Chrome, with and without the launcher installed.

## V09. Documentation

- **Depends on:** V01–V07.
- **Owns:** `README.md`, `docs/KNOWN_LIMITATIONS.md`, `docs/TROUBLESHOOTING.md`, `docs/ARCHITECTURE.md` and `docs/DESIGN.md` (as-built notes only), `tests/unit/docs.test.ts`.
- **Do:** README: download from the site's `/launcher` (or the Releases page), one universal dmg, automatic updates and when they fall back to "download again" (app not in «Программы»), developer release process (bump `version`, tag `vX.Y.Z`, review the draft, Publish; `workflow_dispatch` dry run), `pnpm dist:mac` now universal. KNOWN_LIMITATIONS: macOS only (Windows after v1 is approved), unsigned with ad-hoc signature, updates verified by SHA-512 from the release feed but not by an Apple signature, in-place update needs the app in a writable folder, site link only opens the launcher. TROUBLESHOOTING: the `UPDATE_*` codes and what to do, "the site button does nothing", `update.log`. `docs.test.ts`: TROUBLESHOOTING lists the `UPDATE_*` codes; README names the scheme and the download page.
- **Acceptance:** docs tests green; a parent can install and update from README alone (reviewer read-through).

## V10. Release v0.2.0 and acceptance

- **Depends on:** everything above, the flip (P0), the owner for publishing.
- **Owns:** new `docs/ACCEPTANCE-v0.2.md` (no personal paths or machine details; screenshots stay out of the repo).
- **Do and record:**
  1. Tag `v0.2.0` → CI publishes the release (V04). The owner checks it afterwards.
  2. On a Mac, as a friend would: download the dmg **with a browser** from the release (later from the site), Gatekeeper flow from README, first start, 26.3 install and play, stop, restart; 1.21.1 still plays; `open 'mcworld-launcher://open'` with the launcher closed and open.
  3. Update: bump to `0.2.1` (one-line change), tag; CI publishes. The installed 0.2.0 in `/Applications` shows «Есть новая версия» within 15 s of a start (or via «Проверить обновления»), downloads, «Перезапустить и обновить» → 0.2.1 starts **with no Gatekeeper dialog**; `xattr -l` on the new bundle shows no `com.apple.quarantine`; worlds, nickname and settings unchanged; `update.log` shows the swap. A copy started from `~/Downloads` (translocated) shows the manual state and its button opens the site.
  4. Site (after V08): the button opens the installed launcher; with the launcher removed, the fallback panel's dmg link downloads 0.2.1.
- **Acceptance:** `ACCEPTANCE-v0.2.md` has a pass/fail row with evidence for every item above and lists what was not verified.

---

## 4. Ownership summary

| File | Steps |
| --- | --- |
| docs redactions, `.gitignore`, `.gitleaks.toml`, `docs/PUBLISHING.md` | P0 |
| `src/shared/versions.ts`, `JavaSetting.tsx`, KNOWN_LIMITATIONS (offline, versions) | V01 |
| `electron-builder.yml`, `build/adhoc-sign.cjs`, `package.json` scripts/version | V02 (V06 adds one `extraResources` entry) |
| `src/main/deepLink.ts` | V03 |
| `.github/workflows/release.yml` | V04 |
| `src/shared/release.ts`, `src/shared/update.ts`, `src/main/update/**` | V05, V06 |
| `UpdateBanner.tsx`, Settings launcher row, `ru.ts` update keys | V07 |
| MC-World repo files (`app/launcher/platforms.ts` is the single supported-platform list) | V08 |
| README, TROUBLESHOOTING, `docs.test.ts` | V09 |
| `src/main/index.ts`, `src/shared/ipc.ts`, `src/preload/bridge.ts`, `package.json` deps | V03, V05 (additive, sequential) |

## 5. Who verifies what

| What | Automated | Agent on this Mac | Owner |
| --- | --- | --- | --- |
| Secrets/personal-data scan (P0) | gitleaks, trufflehog, grep | runs them, writes `PUBLISHING.md` | approves; decides D1/D2; the release manager flips |
| 26.3 default, Java display (V01) | unit + network tests | `pnpm dev` run | — (already verified 26.3) |
| Universal build, ad-hoc signature, scheme in `Info.plist` (V02) | `release.yml` checks | `pnpm dist:mac` + commands | — |
| Deep link (V03) | parser tests | `open mcworld-launcher://…` on the packaged app | — |
| Release (V04) | dry run, tag run | `gh release view` | pushes the tag |
| Gatekeeper first open of a browser-downloaded dmg | — | dialog screenshot (Screen Recording) | the "Open Anyway" click and password/Touch ID |
| Update service, feed parsing, swap/rollback script (V05, V06) | unit + macOS integration tests | — | — |
| Real update 0.2.0 → 0.2.1 (V10) | — | driven by an agent if Accessibility is granted; otherwise the owner clicks «Перезапустить и обновить» | publishes 0.2.1 |
| Site button and `/launcher` (V08) | MC-World tests incl. UA detection | Safari/Chrome click-through on the Mac; disabled state checked with device emulation (iPad, iPhone, Android, Windows UA) | approves the production release of the site; a real iPad check if one is at hand |

## 6. Risks

| Risk | Likelihood / impact | Mitigation |
| --- | --- | --- |
| Something personal or secret becomes public with the repo | Medium / high (cannot be taken back) | P0 scans history, not just the tree; D1 rewrite before the flip; push protection and secret scanning on afterwards |
| The in-place updater leaves a broken app | Low / high | Verify size, SHA-512, bundle id, version, signature validity and architecture before swapping; atomic move with rollback; `manual` fallback; real 0.2.0 → 0.2.1 test |
| A future macOS release starts assessing non-quarantined, ad-hoc signed updates (Gatekeeper tightening) | Low / medium | The update then degrades to the `manual` path (download again); D3 (c), a Developer ID, is the durable fix |
| Universal build and the ad-hoc `afterSign` hook interact badly (unsigned merged app, "damaged") | Medium / medium | V02 and V04 check `codesign --deep --strict` on the app inside the dmg and `lipo` |
| Kids cannot get past "Open Anyway" on first install | High / medium | Unchanged from v0.1: README and the site's `/launcher` page give the exact steps for a parent; only needed once thanks to in-place updates |
| Custom URL scheme behaves differently per browser (Safari error sheet, Chrome prompt) | Certain / low | The site never depends on detecting success: the download link is always visible and the panel appears after 1.5 s |
| Platform detection is wrong for some browser (e.g. a desktop-mode mobile browser, privacy UA spoofing) | Low / low | Unknown → disabled with a note and a «Подробнее» link to `/launcher`, where the dmg link is always available |
| GitHub `releases/latest/download` unreachable for some users | Low / high | Feed URL and site link are single constants; moving to MC World's Cloudflare R2 is one launcher release + one site change |
| Public repo invites fork PRs that run workflows | Low / medium | Fork PR workflows need approval; `GITHUB_TOKEN` read-only by default; release only on maintainer-created `v*` tags (ruleset) |
| Java 25 runtime not published for Intel Macs (`mac-os`) | Low / high | V01 network test asserts it for both macOS keys |
