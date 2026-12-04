# MC World Launcher: implementation plan (v0.1, macOS)

Status: plan, 2026-12-04. Target OS: **macOS only** (Apple Silicon primary, Intel secondary), per the owner's decision. Read [ARCHITECTURE.md](ARCHITECTURE.md) and [DESIGN.md](DESIGN.md) first; this plan refers to their sections as `A§n` and `D§n`.

Steps may be given to different implementers (e.g. a Sonnet worker and a Codex worker). Each step is self-contained: it lists what it depends on, the files it **owns** (only that step creates or edits them), what it must not touch, and how to prove it is done.

## 0. Rules for every step

### Working rules

1. One step = one commit (message `Sxx: <slug>`) on the integration branch `egorka-dino/launcher-plan` (the owner's override of the earlier branch-per-step rule). A step that is handed to a parallel implementer may use its own branch `launcher/<step-id>-<slug>` and is merged back into the integration branch by the coordinator. Do not push to remotes unless the coordinator says so.
2. Edit only the files the step owns. If a step needs a change in a file it does not own (most often `src/shared/*`), stop and ask the coordinator; do not edit it. Small additive exceptions are named in each step.
3. Dependencies are installed once in S00. A later step that truly needs a new package asks the coordinator first, because `package.json` and `pnpm-lock.yaml` are owned by S00 (and S16 for build-only tooling).
4. `src/core` and `src/shared` never import `electron` (lint rule from S00).
5. Every step ends with: its tests passing, `pnpm typecheck && pnpm lint && pnpm test` green on the whole repo, a short "Known limitations" list in the PR description, and docs updated if the step changes behavior described in A or D (spec §13).
6. Never substitute fake success for real game execution in acceptance (spec §10). Fakes exist for unit tests and for UI development only.
7. Never write tokens, codes or secrets to logs, fixtures, snapshots or commit history.

### Commands (created in S00, used by every step)

| Command | What it does |
| --- | --- |
| `pnpm dev` | electron-vite dev: launcher window with hot reload |
| `pnpm dev:ui` | renderer only in a browser with the fake bridge (S12); shows a "FAKE BRIDGE" banner |
| `pnpm typecheck` | `tsc --noEmit` for node and web projects |
| `pnpm lint` | ESLint (incl. `no-restricted-imports` for electron in core/shared) |
| `pnpm test` | Vitest unit + integration (no internet) |
| `pnpm test:network` | Vitest tests tagged network (real Mojang endpoints) |
| `pnpm build` | electron-vite production build into `out/` |
| `pnpm dist:mac` | electron-builder for the current Mac arch into `dist/` (S16) |
| `pnpm spike` | runs `scripts/spike.ts` with tsx (S01) |

### Dependency graph and lanes

```
S00 scaffold ──► S01 spike (GATE) ──► S02 contracts (FROZEN after merge)
                                          │
        ┌──────────────┬─────────┬────────┼─────────┬─────────┬──────────┬───────────┐
        ▼              ▼         ▼        ▼         ▼         ▼          ▼           ▼
   S03 settings   S04 versions  S05 java  S06 install S07 session S08 launch S09 diag  S10 controller
        └──────────────┴─────────┴────────┴─────────┴─────────┴──────────┴───────────┘
                                          ▼
                                   S11 main + IPC + preload
S02 ──► S12 renderer foundation ──► S13 play screen
                                ├─► S14 settings screen
                                └─► S15 nickname dialog + log drawer
S11 ──► S16 packaging + CI (macOS)
S11 + S13..S15 ──► S17 README + docs ──► S18 integration + manual acceptance
```

Suggested split for two implementers after S02: **Lane A (main process)** S03, S04, S05, S06, S07, S08, S09, S10, then S11. **Lane B (renderer)** S12, S13, S14, S15. Either lane takes S16/S17. S18 is done by one integration owner.

---

## S00. Scaffold, tooling and security baseline

- **Depends on:** nothing.
- **Owns:** `package.json`, `pnpm-lock.yaml`, `.npmrc`, `.gitignore`, `.nvmrc`, `tsconfig*.json`, `electron.vite.config.ts`, `vitest.config.ts`, `eslint.config.js`, `.prettierrc`, `components.json`, `src/main/index.ts` (initial), `src/main/window.ts`, `src/preload/index.ts` (initial stub), `src/renderer/index.html`, `src/renderer/main.tsx`, `src/renderer/App.tsx` (placeholder), `tests/unit/window.test.ts`, `tests/unit/build-format.test.ts`.
- **Do:**
  1. Node 22 LTS (`.nvmrc`), pnpm 10, `"type": "module"`. Create with `pnpm create @quick-start/electron` (react-ts template) or by hand; then align with A§3.
  2. Install and pin (exact versions, no `^`) the full runtime set: `electron`, `electron-vite`, `react`, `react-dom`, `@xmcl/core`, `@xmcl/installer`, `electron-store`, `zod`, `tailwindcss`, `@tailwindcss/vite`, `lucide-react`, `class-variance-authority`, `clsx`, `tailwind-merge`, Radix packages required by the shadcn components in D§3.6, `sonner`, `@fontsource/jost`, `@fontsource/press-start-2p`, `@fontsource/jetbrains-mono`. Dev: `typescript`, `vitest`, `@vitest/coverage-v8`, `jsdom`, `@testing-library/react`, `@testing-library/user-event`, `eslint`, `typescript-eslint`, `eslint-plugin-react-hooks`, `prettier`, `tsx`, `conf`, `electron-builder`.
  3. `strict: true` plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` in all tsconfigs. Path aliases `@shared/*`, `@core/*`, `@adapters/*`, `@renderer/*`.
  4. electron-vite: main as ESM; **preload output forced to CommonJS** (`build.rollupOptions.output.format: 'cjs'`, `entryFileNames: '[name].cjs'`) because sandboxed preloads cannot be ESM (A§12). Main loads `../preload/index.cjs`.
  5. `window.ts` exports `createMainWindow()` and a pure `mainWindowOptions()` with exactly the options in A§2 (1000×650, min 800×550, `contextIsolation`, `sandbox`, no `nodeIntegration`, `titleBarStyle: 'hiddenInset'`, `backgroundColor: '#1a1d22'`), navigation blocking and `setWindowOpenHandler` deny. `index.ts` calls `app.setName('MC World Launcher')` and `requestSingleInstanceLock()`.
  6. CSP meta tag from A§2 in `index.html`.
  7. ESLint `no-restricted-imports`: `electron` forbidden in `src/core/**`, `src/shared/**`, `src/renderer/**`; Node built-ins (`fs`, `child_process`, `path`, `os`, `node:*`) forbidden in `src/renderer/**` and `src/shared/**`.
  8. Scripts from §0 (stubs for `dev:ui`, `spike`, `dist:mac` that print "added in S12/S01/S16").
- **Acceptance:**
  - `pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test && pnpm build` succeeds on macOS.
  - `pnpm dev` opens a 1000×650 window with background `#1a1d22`; it cannot be resized below 800×550.
  - In the window's DevTools console, `typeof require` and `typeof process` are `"undefined"`.
  - Starting the app twice leaves one window (second instance focuses the first).
  - Adding `import 'electron'` to any file under `src/core/` makes `pnpm lint` fail (try it, then revert).
- **Verify:** `tests/unit/window.test.ts` asserts `mainWindowOptions()` values; `tests/unit/build-format.test.ts` runs after `pnpm build` and asserts `out/preload/index.cjs` exists and does not start with `import `. Manual checks above.

## S01. Feasibility spike (GATE)

Spec §13: prove XMCL install, Java runtime resolution and a real game start before building services or UI.

- **Depends on:** S00.
- **Owns:** `scripts/spike.ts`, `docs/SPIKE.md`.
- **Do:** a standalone Node script (no Electron), run with `pnpm spike -- <flags>`:
  1. `getVersionList()`; pick `1.21.1`; print its `url` and `sha1`.
  2. Install into `./.spike/game` using the 6.x calls in A§6.3. Print phase progress (bytes/files) at most once per second from `onEvent`.
  3. `fetchJavaRuntimeManifest()`; select `java-runtime-delta` for `mac-os-arm64` (or `mac-os` on Intel); install with `createJavaRuntimeInstallWorkflow` into `./.spike/runtimes/java-runtime-delta`. Probe the resulting `java` (`-XshowSettings:properties -version`) and print version + `os.arch`.
  4. `diagnoseInstallation(resolved)` must return `undefined`.
  5. Launch with `launch()` from `@xmcl/core`, `maxMemory: 2048`. Session: The session is always offline (A§6.1): `--nickname=<name>` (default `SpikeDev`), UUID derived as in A§6.1, placeholder access token. Watch stdout for `Sound engine started` (success marker) within 180 s, then terminate the game with SIGTERM and report the exit code.
  6. `--cancel-after=<seconds>`: abort the install with `AbortController` after N seconds; a second run without the flag must complete.
  7. Never print the access token; print `accessToken: <redacted len=N>` (it is only a placeholder, but the habit is the point).
- **Acceptance (all recorded in `docs/SPIKE.md` with timings, versions and log excerpts):**
  - Fresh run on Apple Silicon: install completes, `diagnoseInstallation` is clean, Java is 21.x `aarch64`, the game prints `Sound engine started` and exits after SIGTERM.
  - Immediate second run: zero bytes downloaded (report bytes from `onEvent`) and the game starts again.
  - `--cancel-after=10` then a normal run: second run completes and only downloads the remaining files.
  - SPIKE.md lists: exact package versions; the exact installer calls that worked (and any deviation from A§6.3); the Mojang runtime java path inside the runtime folder; which `userType` value the game accepts for an offline session; download size and duration; problems found.
- **Gate:** if any of the first three bullets fails, stop and escalate to the coordinator with SPIKE.md. Do not start S02.
- **Verify:** run the commands above; attach SPIKE.md. `.spike/` is gitignored.

## S02. Shared contracts, ports and lifecycle reducer (FROZEN after merge)

- **Depends on:** S01 passed.
- **Owns:** `src/shared/ipc.ts`, `src/shared/settings.ts`, `src/shared/lifecycle.ts`, `src/shared/errors.ts`, `src/shared/versions.ts`, `src/core/ports.ts`, `src/core/lifecycle.ts`, `src/core/services/types.ts` (service interfaces only), `tests/unit/lifecycle.test.ts`, `tests/unit/settings-schema.test.ts`, `tests/unit/ipc-schemas.test.ts`, `tests/unit/errors.test.ts`.
- **Do:**
  1. Types and Zod schemas exactly as A§4, A§5.1, A§5.3, A§9. `Settings` schema: `{ schemaVersion: 1, selectedVersion: string, profile: { username: string }, memoryMb: int, java: { mode: 'auto' } | { mode: 'custom', path: string }, gameDir: string, showUnverified: boolean, window: { width, height, x?, y?, maximized } }`; defaults and limits per D§5.6; a `settingsLimits(totalMemoryMb)` pure function.
  2. Username schema `/^[A-Za-z0-9_]{3,16}$/`, also used as the nickname schema. Session types: `SessionSummary { nickname: string | null; uuid: string | null }`, `LaunchSession { name; uuid; accessToken; userType }` (offline only, A§6.1).
  3. `ErrorCode` union with every code in A§9; `LauncherError`; `toPublicError(e, t)` mapping `errno` codes and unknowns per A§9 (message lookup injected as `t` so shared code has no i18n dependency).
  4. `reduce(state, event): { state, effect }` pure, implementing the table in A§5.1 (as refined in A§5.1 "As implemented in S02"), rejecting busy-state `PLAY`/`INSTALL` with an `ALREADY_RUNNING` effect.
  5. Service interfaces from A§4 in `src/core/services/types.ts`; ports in `src/core/ports.ts`.
  6. `LauncherBridge` type in `ipc.ts`: the exact object the preload will expose (A§5.3).
- **Acceptance:**
  - Lifecycle tests cover every row of the A§5.1 table, plus: cancel during installing ends in `checking`; `PLAY` while `running` is rejected; `EXITED(0)` after `STOP` → `idle{installed}`; `EXITED(1)` → `error{GAME_CRASHED, retry:'play'}`.
  - Settings tests: defaults valid; memory clamped/rejected outside limits for 8 GB and 16 GB machines; invalid custom java path (relative, empty, > 1024 chars) rejected; unknown keys stripped.
  - IPC schema tests: each channel with a payload rejects wrong types, extra-long strings and missing fields.
  - Error mapping tests: `ENOSPC`→`DISK_FULL`, `EACCES`→`PERMISSION_DENIED`, `ENOTFOUND`→`NETWORK_OFFLINE`, random `Error`→`UNKNOWN`.
- **Verify:** `pnpm test -- tests/unit/lifecycle.test.ts tests/unit/settings-schema.test.ts tests/unit/ipc-schemas.test.ts tests/unit/errors.test.ts`; coverage of `src/core/lifecycle.ts` ≥ 95 % lines.
- **As built:** two additive shared files besides the listed ones, `src/shared/java.ts` (`JavaProbe`, `ResolvedJava`, `JavaRequirement`) and `src/shared/session.ts` (`SessionSummary`, `LaunchSession`, `Profile`). Service interfaces keep the plain names (`SettingsService`); implementations are classes named `<Name>Impl` in `src/core/services/<Name>.ts`. `SettingsService.onChange`, `SessionService.onChange` and the `DiagnosticsService` game-log hooks exist so main can push `session:changed` and `game:log`. `MinecraftInstaller.javaRequirement()` reads the version JSON's `javaVersion`.
- **After merge:** these files change only through a coordinator-approved PR, because steps S03–S15 code against them.

## S03. SettingsService, ProfileService, stores and paths

- **Depends on:** S02.
- **Owns:** `src/core/services/SettingsService.ts`, `src/core/services/ProfileService.ts`, `src/adapters/store/electronStore.ts`, `src/adapters/store/confStore.ts`, `src/adapters/store/memoryStore.ts`, `src/adapters/paths.ts`, `tests/unit/settings-service.test.ts`, `tests/unit/profile-service.test.ts`, `tests/unit/paths.test.ts`, `tests/integration/settings-persistence.test.ts`.
- **Do:** services per A§4 over the `KeyValueStore` port; `update()` validates the merged result with the S02 schema before writing (invalid → `SETTINGS_INVALID`, nothing written); `ProfileService` stores the username inside settings. `paths.ts` exports `resolvePaths(userDataDir)` (A§7) and `assertAllowedGameDir(dir, home)` rejecting the forbidden directories in A§7 (case-insensitive, resolves symlinks with `fs.realpath` when the path exists). `electronStore.ts` wraps electron-store with `name: 'config'`; `confStore.ts` wraps `conf` with a `cwd` for tests.
- **Acceptance:**
  - Settings written through `confStore` in a temp dir survive creating a new service instance (simulated restart).
  - Corrupt JSON on disk → service falls back to defaults, logs a warning, and keeps a backup `config.corrupt-<ts>.json` (never silently discards user data).
  - `assertAllowedGameDir` rejects `~/Library/Application Support/minecraft`, `…/minecraft/subdir`, `…/tlauncher`, and a symlink pointing into them; accepts the default game dir.
- **Verify:** `pnpm test -- tests/unit/settings-service.test.ts tests/unit/profile-service.test.ts tests/unit/paths.test.ts tests/integration/settings-persistence.test.ts`.

## S04. VersionService and manifest adapter

- **Depends on:** S02.
- **Owns:** `src/core/services/VersionService.ts`, `src/adapters/xmcl/versionManifest.ts`, `tests/fixtures/version_manifest_v2.json` (trimmed real copy: latest 5 releases, 5 snapshots, 1.21.1), `tests/unit/version-service.test.ts`, `tests/integration/version-manifest.network.test.ts`.
- **Do:** A§6.2. Cache file `cache/version_manifest_v2.json` with `{ fetchedAt, manifest }`; 10 s fetch timeout; returns `source: 'network' | 'cache'`; `MANIFEST_UNAVAILABLE` when neither. Releases only; `supported` from `SUPPORTED_VERSIONS`; `includeUnverified` toggles non-supported releases. `getMeta(id)` returns the manifest entry (url, sha1). Install status is not computed here (S06 provides it; S10 merges).
- **Acceptance:** unit tests with the fixture: snapshots excluded; default list = `['1.21.1']`; with `includeUnverified` all releases sorted newest first, 1.21.1 `supported: true`, others false; network failure + cache → `source: 'cache'`; network failure + no cache → `MANIFEST_UNAVAILABLE`; malformed JSON from network does not overwrite a good cache.
- **Verify:** `pnpm test -- tests/unit/version-service.test.ts`; `pnpm test:network -- version-manifest` fetches the real manifest and finds 1.21.1 with a 40-char sha1.

## S05. JavaService and Java runtime adapter

- **Depends on:** S02.
- **Owns:** `src/core/services/JavaService.ts`, `src/adapters/xmcl/javaRuntime.ts`, `tests/fixtures/fake-java/` (shell scripts `java-21-arm64`, `java-17-arm64`, `java-21-x64`, `not-java`, each printing realistic `-XshowSettings:properties -version` stderr), `tests/unit/java-selection.test.ts`, `tests/integration/java-detection.test.ts`.
- **Do:** A§6.4. Pure `selectJava(requirement, candidates, systemArch)` used by `resolve()`. `probe()` spawns with a 10 s timeout and parses `java.version` and `os.arch` (`aarch64`→`arm64`, `x86_64`/`amd64`→`x64`). Mojang platform key mapping function (`darwin/arm64`→`mac-os-arm64`, `darwin/x64`→`mac-os`; `win32/x64`→`windows-x64` and `linux/x64`→`linux` included for later ports). `ensure()` installs to `runtimesDir/<component>` using `createJavaRuntimeInstallWorkflow` with progress and abort signal; the java path inside the runtime comes from SPIKE.md.
- **Acceptance:** selection tests: managed runtime preferred over system; wrong major rejected; x64 rejected on arm64; custom path honored and never auto-replaced; nothing suitable → `missing` with component `java-runtime-delta`, major 21. Integration with fake scripts: correct parse for all four, `not-java` → `JAVA_INVALID`, a script that sleeps 20 s → timeout → `JAVA_INVALID`.
- **Verify:** `pnpm test -- tests/unit/java-selection.test.ts tests/integration/java-detection.test.ts`. Real download is covered by S01 and S18, not by automated tests.

## S06. InstallationService and installer adapter

- **Depends on:** S02.
- **Owns:** `src/core/services/InstallationService.ts`, `src/adapters/xmcl/installer.ts`, `tests/fixtures/mini-version/` (a fake version JSON `test-1.0.json` whose client jar, 3 libraries and asset index with 5 objects point at a local server, with correct sha1s), `tests/helpers/fixtureServer.ts`, `tests/unit/installation-service.test.ts`, `tests/integration/installation-workflow.test.ts`.
- **Do:** A§6.3. The adapter takes an optional `hosts` override (asset host, base URLs) used only by tests; production never sets it. Map XMCL `onEvent` to `InstallProgress`; throttle to ≤ 10 updates/s. `status()` = `missing` / `partial` / `installed` from `diagnoseInstallation`. Use the calls from docs/SPIKE.md: `createDefaultNodeInstallRuntime({ signal, tracker })` per stage, `useHashForAssetsIndex: true` for the asset resolvers (otherwise diagnose reports the asset index as broken), bytes from `ProgressTrackerMultiple`, `totalFiles` from the file list. `@xmcl/installer` is pinned to 6.3.7 and `@xmcl/unzip` is patched (SPIKE problems 1 and 2). No code path deletes files outside what XMCL replaces after a failed checksum.
- **Acceptance (integration, real XMCL against `fixtureServer`):**
  - Fresh install into a temp game dir → `status` = `installed`.
  - Second install → fixture server receives zero file requests (only metadata if any).
  - Abort after the first 2 files (server delays responses) → promise rejects with `CANCELLED`, `status` = `partial`; a retry downloads only the missing files (count server hits) and ends `installed`.
  - Server returns a corrupted library twice then the right bytes → install succeeds (retries); always corrupted → `CHECKSUM_MISMATCH`.
  - A pre-existing `saves/MyWorld/level.dat` and `options.txt` in the game dir are byte-identical after install, cancel and retry.
  - Deleting one asset object after install → `status` = `partial` (proves status is not a single-file existence check, spec §7).
- **Verify:** `pnpm test -- tests/unit/installation-service.test.ts tests/integration/installation-workflow.test.ts`.

## S07. SessionService (offline)

- **Depends on:** S02.
- **Owns:** `src/core/services/SessionService.ts`, `src/core/offlineUuid.ts`, `tests/unit/session-service.test.ts`, `tests/unit/offline-uuid.test.ts`.
- **Do:** A§6.1. `SessionService` takes `ProfileService` (S02 interface; tests use a fake) and builds on it: `get()` returns `{ nickname, uuid }` (both `null` when there is no valid nickname); `setNickname(name)` validates with the S02 username schema (`NICKNAME_INVALID`, nothing persisted), persists through `ProfileService.setUsername`, and notifies subscribers (`onChange`) so main can push `session:changed`; `launchSession()` returns `{ name, uuid, accessToken: OFFLINE_ACCESS_TOKEN, userType }` or throws `NICKNAME_REQUIRED`. `offlineUuid(name)`: UUID v3 (MD5 of `OfflinePlayer:<name>`, version 3, variant bits set), the same algorithm as vanilla. No network, no secrets, no Electron, no extra dependencies.
- **Acceptance:** unit tests: `offlineUuid` matches known vectors (cross-check with `@xmcl/user` `offline()` in a throwaway local script, record the result in the commit message); same name → same UUID, different case → different UUID; `setNickname` rejects `''`, `ab`, 17 chars, `a b`, `Игорь`, `Steve!`, accepts `Steve`, `_x_`, `A1b2C3`; invalid input persists nothing and leaves the old nickname; `launchSession()` throws `NICKNAME_REQUIRED` with no nickname; nickname survives a new service instance over the same fake profile store; `onChange` fires once per successful change.
- **Verify:** `pnpm test -- tests/unit/session-service.test.ts tests/unit/offline-uuid.test.ts`. The real game launch with an offline session is covered by S01 and S18.

## S08. LaunchService and launcher adapter

- **Depends on:** S02.
- **Owns:** `src/core/services/LaunchService.ts`, `src/adapters/xmcl/launcher.ts`, `tests/fixtures/fake-game.mjs` (a Node script that prints lines to stdout/stderr, then exits with a code from argv or on SIGTERM), `tests/unit/launch-service.test.ts`, `tests/integration/process-lifecycle.test.ts`.
- **Do:** A§6.5. The adapter wraps `launch()` + `createMinecraftProcessWatcher()` and exposes `GameProcessHandle`. The game writes log4j XML events to stdout (SPIKE problem 6): the adapter assembles events (multi-line CDATA, partial chunks, `\r\n`) and emits `[LEVEL] logger: message` lines; plain stderr lines pass through. `stop()`: SIGTERM, SIGKILL after 10 s (timer injectable for tests). Duplicate start → `ALREADY_RUNNING`. Launch arguments are passed to the logger only after `redact()` (S09 provides `redact`; until merged, import from `@shared/redact` is not available, so the adapter accepts a `redact` function in its constructor).
- **Acceptance:** integration with a `GameProcessLauncher` test implementation that spawns `process.execPath tests/fixtures/fake-game.mjs`: lines arrive in order on the right stream; exit code 0 and 3 are reported; `stop()` ends a process that ignores SIGTERM within the (shortened) kill timeout; a second `start` while running is rejected; spawn of a non-existent binary → `LAUNCH_FAILED`. Unit: `buildLaunchOptions()` (pure) puts `maxMemory` from settings, `gameProfile` and the placeholder token from the offline session, `launcherName`/`launcherBrand` per A§6.5.
- **Verify:** `pnpm test -- tests/unit/launch-service.test.ts tests/integration/process-lifecycle.test.ts`.

## S09. DiagnosticsService, logger and redaction

- **Depends on:** S02.
- **Owns:** `src/shared/redact.ts` (additive new file in shared, allowed for this step), `src/adapters/log/fileLogger.ts`, `src/core/services/DiagnosticsService.ts`, `tests/unit/redact.test.ts`, `tests/unit/diagnostics.test.ts`.
- **Do:** A§8. JSON-lines logger with rotation (5 MB × 3); game log per launch `game-<timestamp>.log`, keep 5; 2000-line ring buffer; `collect()` report exactly as A§8.
- **Acceptance:** redaction tests with realistic samples: a JWT, `--accessToken eyJ…`, `{"refresh_token":"…"}`, `Authorization: Bearer …`, a home path → none of the secret values remain, `~` replaces the home dir; non-secret text unchanged. `collect()` output contains every field in A§8 and passes the redaction test. Rotation test writes > 5 MB and finds ≤ 3 files.
- **Verify:** `pnpm test -- tests/unit/redact.test.ts tests/unit/diagnostics.test.ts`.

## S10. GameController (core orchestration)

- **Depends on:** S02 (codes against service interfaces; uses fakes, so it can run in parallel with S03–S09).
- **Owns:** `src/core/GameController.ts`, `tests/helpers/fakeServices.ts`, `tests/unit/game-controller.test.ts`, `tests/integration/controller-flow.test.ts`.
- **Do:** A§4 and A§5.2: drives the S02 reducer, performs side effects, emits state to subscribers, owns the single `AbortController` for install, remembers `thenPlay`, re-checks on version/settings change. Dev-only `MCWL_FAKE_ERROR=<CODE>` makes the next `primary()` fail with that code (for D§8 design review); ignored when `import.meta.env.PROD`.
- **Acceptance:** with fake services: `primary()` on missing install goes checking → installing(java) → installing(game) → checking → launching → running; cancel mid-install → `idle{partial}` and a retry resumes; `primary()` twice quickly starts one install; no valid nickname → `error{NICKNAME_REQUIRED}`; game exit 1 → `error{GAME_CRASHED}`; `stop()` → stopping → idle. Integration test: controller + real S06 adapter on the fixture server + S08 with fake-game, end to end without Electron (runs once S06 and S08 are merged; mark `skip` until then).
- **Verify:** `pnpm test -- tests/unit/game-controller.test.ts tests/integration/controller-flow.test.ts`.

## S11. Main process composition, IPC handlers, preload bridge

- **Depends on:** S03–S10 merged.
- **Owns:** `src/main/container.ts`, `src/main/ipc.ts`, `src/main/index.ts` (extends S00's), `src/main/window.ts` (window-preference persistence only), `src/preload/index.ts`, `tests/unit/ipc-handlers.test.ts`, `tests/unit/production-bundle.test.ts`.
- **Do:** build adapters/services in `container.ts` with paths from `resolvePaths(app.getPath('userData'))`. Register every channel in A§5.3: `schema.parse` → service/controller → `{ ok, value | error }`. Push events with throttling (state immediately, progress ≤ 10/s, logs ≤ 4 batches/s). Native dialogs for `dialog:*`; `shell.openPath` for folders; `shell.openExternal` only for the allow-list. Persist window size/position on `close` (debounced on resize). Close confirmation during install (D§5.7). Preload exposes exactly `LauncherBridge`.
- **Acceptance:**
  - Handler tests (handlers are plain functions taking a container) reject invalid payloads with `{ ok: false, error.code: 'SETTINGS_INVALID' }` or a Zod-derived validation code and never call the service.
  - `production-bundle.test.ts` (after `pnpm build`): `out/main/*.js` contains no `MCWL_FAKE_ERROR` string and `out/renderer` contains no fake-bridge marker. (Offline sessions are a shipped feature, so there is nothing else to strip.)
  - `pnpm dev` → in DevTools, `Object.keys(window.launcher)` lists only the bridge namespaces; `window.launcher.versions.list({ includeUnverified: false })` resolves with 1.21.1; `window.launcher.settings.update({ memoryMb: -1 })` resolves `{ ok: false }`.
  - Resize the window, quit, restart: same size and position.
  - With a nickname set, `window.launcher.game.primary()` installs and launches 1.21.1 for real with the offline session (Minecraft window appears).
- **Verify:** `pnpm test -- tests/unit/ipc-handlers.test.ts`; `pnpm build && pnpm test -- tests/unit/production-bundle.test.ts`; manual checks above.

## S12. Renderer foundation

- **Depends on:** S02.
- **Owns:** `src/renderer/styles/tokens.css`, `src/renderer/components/ui/**` (shadcn components), `src/renderer/components/Status.tsx`, `src/renderer/components/Progress.tsx`, `src/renderer/components/TopBar.tsx`, `src/renderer/App.tsx` (replaces S00 placeholder), `src/renderer/i18n/ru.ts`, `src/renderer/i18n/t.ts`, `src/renderer/hooks/*.ts`, `src/renderer/bridge.ts`, `src/renderer/dev/fakeBridge.ts`, `src/renderer/assets/logo.png`, `src/renderer/assets/hero.svg`, `vite.ui.config.ts` (for `pnpm dev:ui`), `tests/unit/renderer/i18n.test.ts`, `tests/unit/renderer/hooks.test.tsx`.
- **Do:**
  1. Tokens and fonts exactly D§3.5. shadcn components from D§3.6, restyled to MC World values.
  2. `ru.ts` contains **every** key in D§6.1–6.3 now, so S13–S15 do not edit it. `t(key, params)` with `{name}` interpolation; missing key throws in dev.
  3. `bridge.ts` returns `window.launcher` (typed `LauncherBridge`) or, under `pnpm dev:ui`, `fakeBridge` with controls (a small floating panel) to switch `GameState`, session and errors for visual work. The fake is never bundled in `pnpm build` (check with the S11 bundle test pattern).
  4. Hooks: `useGameState`, `useSession`, `useSettings`, `useVersions`, `useAppInfo`, each subscribing via the bridge and cleaning up.
  5. `App.tsx`: screen state `'play' | 'settings'`, `TopBar` per D§4 (macOS 80 px inset, drag region, logs and settings icon buttons with tooltips, ⌘, shortcut), placeholders for the screens owned by S13/S14.
  6. `hero.svg`: original pixel landscape per D§7.
  7. Copy `logo.png` from MC World `public/mc-world-icon.png` (resize to 64 px). Do not edit the MC World repo.
- **Acceptance:** `pnpm dev:ui` shows the top bar and hero at 1000×650 and 800×550 with the right fonts (Press Start 2P brand, Jost elsewhere; Cyrillic renders in both); focus ring visible on icon buttons; i18n test asserts every key from D§6 exists and none is empty; hooks test unsubscribes on unmount.
- **Verify:** `pnpm test -- tests/unit/renderer`; screenshots at both sizes attached to the PR.

## S13. Play screen

- **Depends on:** S12.
- **Owns:** `src/renderer/screens/PlayScreen.tsx`, `src/renderer/components/Hero.tsx`, `src/renderer/components/PlayBar.tsx`, `src/renderer/components/AccountCard.tsx`, `src/renderer/components/VersionSelect.tsx`, `src/renderer/components/InstallProgress.tsx`, `src/renderer/components/ErrorBanner.tsx`, `src/renderer/components/OfflineBanner.tsx`, `src/renderer/lib/format.ts`, `tests/unit/renderer/play-bar.test.tsx`, `tests/unit/renderer/format.test.ts`.
- **Do:** D§4, D§5.1–5.3 exactly: state matrix, progress block, account column (offline line, no sign-in), username validation and autosave, version select with meta, offline banner, error banner with actions (primary recovery from D§6.3, "Подробнее" calls an `onOpenLogs` prop, "Скопировать диагностику" calls `bridge.diag.collect()` then `navigator.clipboard.writeText` and a toast), `aria-live` announcements at 25 % steps, `role="alert"` for errors. Pressing Play with no valid nickname calls the `onNeedNickname` prop; "Подробнее" calls `onOpenLogs`; both are wired by S15 through `App.tsx` (S15 may edit `App.tsx` for that wiring only).
- **Acceptance:** component tests with the fake bridge render every D§5.1 row with the exact D§6 copy and the right button variant; invalid username shows the error and keeps the typed value; byte/percent formatting (`format.test.ts`: 0, 9.4 МБ, 604 МБ, unknown totals); primary button is disabled in `checking`/`launching`/`stopping`; Enter on the focused button triggers it once.
- **Verify:** `pnpm test -- tests/unit/renderer/play-bar.test.tsx tests/unit/renderer/format.test.ts`; `pnpm dev:ui` walkthrough of all states at 800×550 with screenshots.

## S14. Settings screen

- **Depends on:** S12.
- **Owns:** `src/renderer/screens/SettingsScreen.tsx`, `src/renderer/components/settings/*.tsx`, `tests/unit/renderer/settings-screen.test.tsx`.
- **Do:** D§5.6 exactly: memory slider using `settingsLimits` from S02 and `app:info` total memory; Java radio group with custom path validation via `bridge.java.validate` (invalid → inline error, not saved); game dir with native picker and `GAME_DIR_FORBIDDEN` message; unverified versions switch; nickname row ("Изменить…" calls an `onEditNickname` prop wired by S15); logs actions; launcher version; busy lock line; back via button/Esc/⌘[.
- **Acceptance:** tests: slider max for 8 GB = 6 ГБ and for 32 GB = 16 ГБ; keyboard steps 0.5 ГБ; invalid custom Java shows the `JAVA_WRONG_VERSION` copy and `settings.update` is not called; controls disabled when state is `running`; Esc calls `onBack`.
- **Verify:** `pnpm test -- tests/unit/renderer/settings-screen.test.tsx`; manual in `pnpm dev` (real bridge): change memory, restart app, value persists.

## S15. Nickname dialog and log drawer

- **Depends on:** S12.
- **Owns:** `src/renderer/components/NicknameDialog.tsx`, `src/renderer/components/LogDrawer.tsx`, `tests/unit/renderer/nickname-dialog.test.tsx`, `tests/unit/renderer/log-drawer.test.tsx`; may edit `src/renderer/App.tsx` only to mount these and wire `onNeedNickname` / `onEditNickname` / `onOpenLogs` / ⌘L.
- **Do:** D§5.4 and D§5.5 exactly. Nickname dialog: validates with the shared username schema, shows `profile.error` inline and keeps the value, saves via `bridge.session.setNickname`, and when opened from Play calls `game.primary()` again after success; Esc/Отмена closes without changes; focus returns to the opener. Log drawer: tabs, ring buffer from `diag:recentLog` + live `game:log`, auto-scroll pause/resume, stderr/WARN coloring, empty state, footer actions.
- **Acceptance:** tests: invalid nicknames (`ab`, 17 chars, `Игорь`) show the error, keep the typed value and do not call `setNickname`; valid nickname calls it once and, from Play, then calls `game.primary()`; Enter submits when valid; Esc closes without calling the bridge and focus returns to the opener; log drawer appends batches in order, keeps at most 2000 lines, stops auto-scroll when scrolled up and shows "Вниз".
- **Verify:** `pnpm test -- tests/unit/renderer/nickname-dialog.test.tsx tests/unit/renderer/log-drawer.test.tsx`; `pnpm dev:ui` screenshots of each dialog state.

## S16. Packaging and CI (macOS)

- **Depends on:** S11.
- **Owns:** `electron-builder.yml`, `build/entitlements.mac.plist`, `resources/icon.icns`, `resources/icon.png`, `.github/workflows/ci.yml`, `.github/workflows/release.yml`; may add build-only devDependencies to `package.json` with the coordinator's OK.
- **Do:** A§10, macOS only: `dmg` + `zip`, arm64 and x64 as separate builds, `hardenedRuntime`, entitlements for Electron JIT (`com.apple.security.cs.allow-jit`, `allow-unsigned-executable-memory`), signing/notarization only when `CSC_LINK`/`APPLE_ID`/`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID` are present. Icon generated from the MC World logo (`iconutil` from a `.iconset`). `pnpm dist:mac` builds for the host arch. CI workflows per A§10. Do not push tags or run the release workflow.
- **Acceptance:** `pnpm dist:mac` on Apple Silicon produces `dist/MC-World-Launcher-0.1.0-mac-arm64.dmg` and `.zip`; the dmg mounts, the app copies to /Applications, opens (after the documented Gatekeeper step) and shows the Play screen; app bundle id `fun.egorka.mcworld.launcher`; `npx asar list` on the bundle shows no `tests/` or `scripts/`; the app size is reported in the PR. Workflows pass `actionlint` (run via `pnpm dlx` or Docker locally).
- **Verify:** commands above; `codesign -dv` output (ad-hoc/unsigned is expected unless secrets exist).

## S17. README and documentation

- **Depends on:** S11, S13–S15 (S16 for the build section).
- **Owns:** `README.md`, `docs/KNOWN_LIMITATIONS.md`, `docs/TROUBLESHOOTING.md`.
- **Do:** spec §11: setup (Node 22, pnpm), development (`pnpm dev`, `pnpm dev:ui`, `MCWL_FAKE_ERROR`), tests, build (`pnpm dist:mac`), parent-friendly install instructions including the Gatekeeper "Open Anyway" steps for macOS 15+, data locations (A§7), how to uninstall without losing worlds, troubleshooting per error code (D§6.3), known limitations (at least: macOS only; one validated version; offline sessions only (no Microsoft sign-in, so online-mode servers reject the player and skins are not shown); unsigned build; no auto-update; no mods; game keeps running when launcher closes).
- **Acceptance:** a person following only the README on a clean Mac with Node installed can run `pnpm install && pnpm dev`; every command in the README exists in `package.json`; every error code in A§9 appears in TROUBLESHOOTING.md.
- **Verify:** reviewer runs the README steps in a fresh clone.

## S18. Integration and manual acceptance (macOS)

- **Depends on:** everything above merged into the integration branch.
- **Owns:** `docs/ACCEPTANCE.md` (results), fixes to any file with the owning step's tests updated.
- **Do:** run the full automated suite, then the manual checklist below on an Apple Silicon Mac (and once on an Intel Mac if available), with the packaged app from S16, not `pnpm dev`. Record date, machine, macOS version, build hash, pass/fail and evidence (screenshot or log excerpt) for each line.
- **Manual acceptance checklist (spec §10/§11, macOS):**
  1. Fresh install: delete `~/Library/Application Support/MC World Launcher`, open the app; Play screen shows 1.21.1 "Не установлена".
  2. Settings open with no nickname set; changing memory and game dir works (FR-01).
  3. Press "Установить и играть" with an empty nickname: the nickname dialog opens; an invalid name is refused with the inline error; a valid name (e.g. `Steve`) saves and the flow continues. The play bar shows "Без входа в аккаунт".
  4. Install continues: progress shows Java then game phases; Minecraft reaches the main menu with the offline nickname in the game (real launch, not a mock); state "Игра запущена"; game log visible in the drawer.
  5. "Остановить игру" ends the game; state returns to "Установлена".
  6. Second launch: no download phase (log shows 0 bytes downloaded); game starts.
  7. Cancel mid-install (fresh game dir), confirm "Установлена не полностью", retry completes.
  8. Quit and reopen: version, username, memory, Java mode, game dir and window size are unchanged.
  9. Set custom Java to `/bin/ls` → `JAVA_INVALID` message; to a Java 17 if available → `JAVA_WRONG_VERSION`; switch back to Auto → plays.
  10. Wi-Fi off: offline banner; installed version still plays; uninstalled version shows `NETWORK_OFFLINE` with "Повторить".
  11. Existing official launcher dir `~/Library/Application Support/minecraft` (if present): checksum of its `launcher_profiles.json` and `saves/` listing unchanged before/after all tests; choosing it as game dir is refused.
  12. "Скопировать диагностику" output contains no home path and no access token argument (search for `eyJ`, `accessToken`, your username).
  13. Design review checklist D§8.
- **Acceptance:** all automated checks green; every checklist line passes or has an accepted, documented limitation; ACCEPTANCE.md committed. Then report to the coordinator.
- **Verify:** `pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm dist:mac`, then the checklist.

---

## Coverage of the spec's test list (§10)

| Spec item | Where |
| --- | --- |
| Configuration validation | S02 settings-schema, S03 settings-service |
| Version manifest parsing | S04 |
| Runtime selection | S05 java-selection |
| Installation / launch state transitions | S02 lifecycle, S10 game-controller |
| IPC input validation | S02 ipc-schemas, S11 ipc-handlers |
| Error mapping | S02 errors |
| Version manifest retrieval (integration) | S04 network test |
| Installation workflow with test adapters | S06 installation-workflow |
| Java process detection | S05 java-detection |
| Process lifecycle monitoring | S08 process-lifecycle |
| Settings persistence | S03 settings-persistence |
| Manual: fresh install, authorized launch, second launch, cancel/retry, persistence, invalid Java | S18 items 1–9 |
| Manual: Windows smoke test | **Deferred** (owner: macOS first) |
