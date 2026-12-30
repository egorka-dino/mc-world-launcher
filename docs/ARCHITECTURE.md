# MC World Launcher: architecture (v0.1, with v0.2 additions)

Status: design, 2026-12-04. Source of requirements: [`spec.md`](../spec.md) ("the spec").

**Target OS (owner, 2026-12-04): macOS first.** v0.1 is planned, built, packaged and accepted on macOS only (Apple Silicon primary, Intel secondary). The spec's Windows x64 smoke test and Windows artifacts are deferred. The code stays portable (no macOS-only APIs outside `adapters/paths.ts`, `main/window.ts` and packaging config), but no Windows or Linux work is planned now. Companion documents: [DESIGN.md](DESIGN.md) for screens and copy, [PLAN.md](PLAN.md) for the implementation order.

**v0.2 (planned 2026-12-04, [PLAN-v0.2.md](PLAN-v0.2.md)), still macOS only:** the repository becomes public and its GitHub Releases carry a universal dmg built by GitHub Actions; the launcher updates itself; the site's MC-Launcher button opens it through the `mcworld-launcher://` link. Minecraft 26.3 is verified and becomes the default for new installs. Windows and other systems are ported only after the macOS feature set is approved as the first version; the code stays portable for that. Sections 1–13 describe v0.1 as built, with v0.2 notes where they change; §14 is the v0.2 design.

The launcher is the desktop app behind the **MC-Launcher** button on the MC World home page (https://mc-world.egorka.fun/). Today that button only says "Лаунчер Minecraft ещё в разработке." The audience is kids, so every flow must work without reading documentation, and every error must say what to do next.

## 1. Decisions at a glance

| Topic | Decision | Why |
| --- | --- | --- |
| Shell | Electron (latest stable, 45.x at time of writing) | Required by spec §2. Keeps one TypeScript codebase that can later target Windows/Linux and lets the XMCL libraries run unmodified in the main process. |
| Build | electron-vite 6 + Vite, pnpm, TypeScript `strict` | Spec §2. electron-vite builds main, preload and renderer with one config and hot reload. |
| UI | React 19, Tailwind CSS v4, shadcn/ui (Radix), lucide-react | Spec §2. MC World already uses Radix-style primitives and Lucide icons, so the look ports directly. |
| Minecraft install | `@xmcl/installer` 6.x install manifests (`executeInstallManifest`) | Spec FR-03. 6.x replaced the old `installTask` API with resumable manifests that validate checksums and skip valid files, which is exactly FR-03. |
| Launch | `@xmcl/core` 2.16 `launch()` + `createMinecraftProcessWatcher()` | Spec FR-05. |
| Java | Mojang's official Java runtime manifest via `fetchJavaRuntimeManifest` + `createJavaRuntimeInstallWorkflow` | "Trusted source" in FR-04. It is what the official launcher uses; the 1.21.1 runtime (`java-runtime-delta`, Java 21.0.13) is published for `mac-os-arm64` and `mac-os` (also `windows-x64` and `linux`, for later) (checked 2026-12-04). |
| Session | The player chooses a saved MC World account or enters a nickname. Minecraft uses the offline UUID derived from the current nickname in either mode. | MC World login is optional and enables the site's profile and server player names (§6.1). |
| Settings | `electron-store` 12 behind a `KeyValueStore` port, validated with Zod | Spec FR-06. |
| Tests | Vitest (unit + integration in Node), manual acceptance for real launches | Spec §10. |
| Packaging | electron-builder: macOS `dmg` + `zip`, separate `arm64` and `x64` builds | Spec §3/§11, narrowed to macOS by the owner's decision. |
| CI | GitHub Actions: `ci.yml` (typecheck, lint, test, build) and `release.yml` (macOS artifacts on tag) | Spec §2, §11. Nothing is pushed or deployed during phase 1. |

Dependencies not named in the spec, each with its reason:

- `@fontsource/jost`, `@fontsource/press-start-2p`, `@fontsource/jetbrains-mono`: MC World's fonts bundled locally so the launcher renders correctly offline and the CSP can stay `'self'`.
- `conf`: the library `electron-store` is built on, used only in Node integration tests as the same `KeyValueStore` implementation without an Electron runtime.
- `tsx` (dev only): runs the feasibility spike script.

No other runtime dependency is added without a written reason in the PR that adds it.

## 2. Process model and security

```
┌────────────── Renderer (Chromium, sandboxed) ──────────────┐
│ React UI. No Node, no fs, no child_process.                 │
│ Talks only to window.launcher (typed bridge).               │
└──────────────▲───────────────────────────┬──────────────────┘
               │ events (state, logs)      │ invoke(channel, payload)
┌──────────────┴──── Preload (contextBridge) ┴─────────────────┐
│ Exposes a fixed object of functions. No generic ipc access.  │
└──────────────▲───────────────────────────┬──────────────────┘
               │                           │
┌──────────────┴──────── Main process ─────▼──────────────────┐
│ ipc/handlers: Zod-validate every payload → call a service   │
│ core/services: use cases + lifecycle state machine          │
│ adapters: XMCL, fs, Java, HTTP, process, store            │
└─────────────────────────────┬────────────────────────────────┘
                              │ spawn
                      ┌───────▼────────┐
                      │ java (Minecraft)│  separate OS process
                      └────────────────┘
```

BrowserWindow settings (all required, checked by a unit test that reads `src/main/window.ts` options):

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`.
- `width: 1000, height: 650, minWidth: 800, minHeight: 550`, resizable, native frame (spec §5). macOS uses `titleBarStyle: 'hiddenInset'` so the top bar can host the logo (other platforms, later, keep the default frame).
- `backgroundColor: '#1a1d22'` to avoid a white flash.
- Navigation is blocked (`will-navigate` → `preventDefault`), `setWindowOpenHandler` denies everything and opens only `https://` URLs from an allow-list (`mc-world.egorka.fun`) with `shell.openExternal`.
- Content-Security-Policy meta tag in `index.html`: `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'`. The renderer makes no network requests; all HTTP happens in main.
- `app.requestSingleInstanceLock()`: a second launcher instance focuses the first and exits. This is the first layer of duplicate-launch prevention.

## 3. Module layout

```
mc-world-launcher/
├─ spec.md
├─ docs/                     ARCHITECTURE.md, DESIGN.md, PLAN.md, SPIKE.md (written in step 1)
├─ package.json              "type": "module", pnpm, engines.node >=22
├─ pnpm-lock.yaml
├─ electron.vite.config.ts
├─ electron-builder.yml
├─ tsconfig.json / tsconfig.node.json / tsconfig.web.json   all "strict": true
├─ vitest.config.ts
├─ components.json           shadcn config (style new-york, css vars, alias @/renderer)
├─ resources/                icon.icns, icon.ico, icon.png (512) from MC World logo
├─ scripts/
│  └─ spike.ts               feasibility spike (step 1); kept as a dev diagnostic
├─ src/
│  ├─ shared/                imported by main, preload and renderer; no Node or DOM APIs
│  │  ├─ ipc.ts              channel names, Zod input schemas, result types, LauncherBridge type
│  │  ├─ settings.ts         Settings Zod schema, defaults, limits
│  │  ├─ lifecycle.ts        GameState and GameEvent types
│  │  ├─ errors.ts           ErrorCode union, LauncherError, toPublicError()
│  │  └─ versions.ts         SUPPORTED_VERSIONS = ['1.21.1'], VersionItem type
│  ├─ core/                  Electron-free; unit/integration tested in plain Node
│  │  ├─ ports.ts            interfaces implemented by adapters (see §4)
│  │  ├─ lifecycle.ts        pure reducer: (state, event) => state
│  │  ├─ GameController.ts   owns the reducer, sequences install → launch, emits state
│  │  └─ services/
│  │     ├─ SettingsService.ts
│  │     ├─ ProfileService.ts     (nickname storage)
│  │     ├─ VersionService.ts
│  │     ├─ JavaService.ts
│  │     ├─ InstallationService.ts
│  │     ├─ LaunchService.ts
│  │     ├─ SessionService.ts     (offline session from nickname)
│  │     └─ DiagnosticsService.ts
│  ├─ adapters/
│  │  ├─ xmcl/               versionManifest.ts, installer.ts, javaRuntime.ts, launcher.ts
│  │  ├─ store/              electronStore.ts (prod), confStore.ts (tests)
│  │  ├─ log/                fileLogger.ts (rotating, redacting)
│  │  └─ paths.ts            resolves all directories (see §7)
│  ├─ main/
│  │  ├─ index.ts            app lifecycle, single-instance lock
│  │  ├─ window.ts           BrowserWindow options and window-preference persistence
│  │  ├─ container.ts        composition root: builds adapters and services
│  │  └─ ipc.ts              registers handlers; validates with schemas from shared/ipc.ts
│  ├─ preload/
│  │  └─ index.ts            contextBridge.exposeInMainWorld('launcher', bridge)
│  └─ renderer/
│     ├─ index.html
│     ├─ main.tsx, App.tsx   screen switch: 'play' | 'settings' (no router library)
│     ├─ styles/tokens.css   MC World tokens → Tailwind @theme + shadcn vars (DESIGN.md §3)
│     ├─ components/ui/      shadcn components restyled to MC World
│     ├─ components/         PlayBar, Hero, VersionSelect, AccountCard, LogDrawer, NicknameDialog …
│     ├─ screens/            PlayScreen.tsx, SettingsScreen.tsx
│     ├─ hooks/              useGameState, useSettings, useSession (subscribe via bridge)
│     └─ i18n/ru.ts          every user-visible string (DESIGN.md §6)
└─ tests/
   ├─ unit/                  pure logic, no network, no real processes
   ├─ integration/           real fs (tmp dirs), local HTTP fixture server, real child processes
   └─ fixtures/              manifest JSON, fake version JSON, fake-java scripts
```

Rule: `src/core` and `src/shared` must not import `electron`. An ESLint `no-restricted-imports` rule enforces it. Only `src/main`, `src/preload` and the Electron adapter `electronStore.ts` may import `electron`.

## 4. Service and port interfaces

These are written first (PLAN step 2) and then frozen; parallel work codes against them. Signatures are TypeScript; all methods that touch IO are async.

```ts
// src/core/ports.ts
export interface KeyValueStore { get<T>(key: string): T | undefined; set<T>(key: string, value: T): void; }
export interface Logger { info(msg: string, data?: object): void; warn(...): void; error(...): void; }   // redacts (see §8)
export interface Http { getJson<T>(url: string, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<T>; }
export interface Clock { now(): number; }
export interface SystemInfo { platform: 'darwin' | 'win32' | 'linux'; arch: 'arm64' | 'x64'; totalMemoryMb: number; }

export interface VersionManifestSource { fetch(signal?: AbortSignal): Promise<RawVersionManifest>; }  // piston-meta
export interface MinecraftInstaller {                      // adapters/xmcl/installer.ts
  diagnose(versionId: string, gameDir: string): Promise<InstallIssueSummary | null>;  // null = complete and valid
  install(meta: MinecraftVersionMeta, gameDir: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<void>;
}
export interface JavaRuntimeInstaller {                    // adapters/xmcl/javaRuntime.ts
  install(component: string, destDir: string, onProgress: (p: InstallProgress) => void, signal: AbortSignal): Promise<string>; // returns java executable
  probe(javaPath: string): Promise<JavaProbe>;             // runs java, returns version, major, arch
  scan(): Promise<JavaProbe[]>;                            // getPotentialJavaLocations + scanLocalJava
}
export interface GameProcessLauncher {                     // adapters/xmcl/launcher.ts
  start(opts: LaunchRequest): Promise<GameProcessHandle>;
}
export interface GameProcessHandle {
  pid: number;
  onOutput(cb: (stream: 'stdout' | 'stderr', line: string) => void): void;
  onExit(cb: (code: number | null, signal: string | null) => void): void;
  kill(signal?: 'SIGTERM' | 'SIGKILL'): void;
}
```

```ts
// Services (src/core/services). Each takes its ports in the constructor.
SettingsService   get(): Settings; update(patch: SettingsPatch): Settings /* Zod-validated, throws SETTINGS_INVALID */; limits(): SettingsLimits
ProfileService    get(): Profile; setUsername(name: string): Profile   // /^[A-Za-z0-9_]{3,16}$/, persists in settings
VersionService    list(opts: { includeUnverified: boolean }): Promise<VersionList>   // { items: VersionItem[]; source: 'network' | 'cache'; fetchedAt }
                  getMeta(id: string): Promise<MinecraftVersionMeta>
JavaService       requirement(versionId: string): Promise<{ component: string; major: number }>
                  resolve(versionId: string): Promise<ResolvedJava | { missing: { component: string; major: number } }>
                  ensure(versionId, onProgress, signal): Promise<ResolvedJava>   // installs managed runtime if needed
                  validateCustom(path: string): Promise<JavaProbe>               // throws JAVA_INVALID / JAVA_WRONG_VERSION / JAVA_WRONG_ARCH
                  detect(): Promise<JavaProbe[]>
InstallationService status(versionId): Promise<'installed' | 'missing' | 'partial'>
                  install(versionId, onProgress, signal): Promise<void>
LaunchService     start(req: { versionId; java: ResolvedJava; session: LaunchSession }): Promise<GameProcessHandle>
                  stop(): Promise<void>; isRunning(): boolean
SessionService    get(): SessionSummary                       // current nickname, offline UUID, and public account summaries
                  setNickname(name: string): SessionSummary   // validates (NICKNAME_INVALID), persists via ProfileService
                  launchSession(): Promise<LaunchSession>     // { name, uuid, accessToken: placeholder, userType }
DiagnosticsService log paths; recentGameLog(lines); collect(): Promise<string> /* redacted report for "Copy" */
GameController    state(): GameState; subscribe(cb); primary(): Promise<void> /* install-if-needed then play */
                  install(); cancel(); stop(); retry(); refresh()   // the only place lifecycle transitions happen
```

`GameController` is the single coordinator the UI drives. Services never call each other except through the controller, which keeps the lifecycle in one place.

## 5. Data flow and lifecycle

### 5.1 Lifecycle state machine (spec §7)

```ts
// src/shared/lifecycle.ts
export type InstallStatus = 'unknown' | 'installed' | 'missing' | 'partial';
export type GameState =
  | { kind: 'idle'; install: InstallStatus }
  | { kind: 'checking'; thenPlay: boolean; verify: boolean }
  | { kind: 'installing'; thenPlay: boolean; step: 'java' | 'game'; phase: 'version' | 'libraries' | 'assets' | 'runtime';
      doneBytes: number; totalBytes: number | null; doneFiles: number; totalFiles: number | null }
  | { kind: 'launching' }
  | { kind: 'running'; pid: number; startedAt: number }
  | { kind: 'stopping' }
  | { kind: 'error'; error: PublicError; retry: 'check' | 'install' | 'play' | null };
```

| From | Event | To | Notes |
| --- | --- | --- | --- |
| any non-busy* | `CHECK` (app start, version change, settings change) | `checking` | |
| `checking` | `CHECKED(status)` | `idle{install: status}` | Uses `diagnose`, never a single-file existence test (spec §7). |
| `idle` / `error` | `INSTALL` or `PLAY` with install ≠ installed | `installing` | `PLAY` remembers `thenPlay = true`. |
| `installing` | `PROGRESS(p)` | `installing` | Throttled to ≤ 10 events/s before IPC. |
| `installing` | `INSTALLED` | `checking` | Re-diagnose; then `idle` or, if `thenPlay`, `launching`. |
| `installing` | `CANCEL` | `checking` | Abort signal fires; partial files stay (they are re-validated, not trusted). Result is `idle{install:'partial' or 'missing'}`. |
| `idle{installed}` / `error` | `PLAY` | `launching` | Requires session + Java; failures go to `error`. |
| `launching` | `STARTED(pid)` | `running` | |
| `running` | `STOP` | `stopping` | SIGTERM, then SIGKILL after 10 s. |
| `running` / `stopping` | `EXITED(code)` | `idle{installed}` if code 0 or user stopped; else `error{GAME_CRASHED, retry:'play'}` | |
| any | `FAIL(err)` | `error` | `retry` chosen by where it failed. |
| `error` | `RETRY` | the step named by `retry` | |

\* busy = `installing`, `launching`, `running`, `stopping`.

**As implemented in S02** (`src/core/lifecycle.ts`, frozen): `reduce(state, event)` returns `{ state, effect }`; `effect` is `null`, `{ type: 'REJECTED', code: 'ALREADY_RUNNING' }` for PLAY/INSTALL while busy, or `{ type: 'IGNORED', event }` for a stale event (state unchanged). `thenPlay` (launch when the work ends) and `verify` (this check follows an install, so anything but `installed` becomes `INSTALL_INCOMPLETE`) live inside `checking`/`installing`, so the reducer needs no other memory. `PLAY` from `idle{unknown}` or from `error` re-checks first (`checking{thenPlay}`), then installs or launches; `RETRY` maps `check` → `checking`, `install` → `installing`, `play` → `checking{thenPlay}`. `STOP`'s `EXITED` (any code) → `idle{installed}`; `EXITED(0)` while running/launching → `idle{installed}`; any other code → `error{GAME_CRASHED, retry:'play', params:{code}}`. Events: `CHECK`, `CHECKED`, `INSTALL`, `PLAY`, `PROGRESS`, `INSTALLED`, `CANCEL`, `STARTED`, `STOP`, `EXITED`, `FAIL`, `RETRY`; dismissing an error banner is `CHECK`. Any `PLAY`/`INSTALL` while busy is rejected with `ALREADY_RUNNING` (second layer of duplicate-launch prevention). The reducer is pure and fully unit-tested; the controller performs side effects after each transition.

### 5.2 "Install and Play" flow

```
UI  PlayBar click ─► bridge.game.primary() ─► ipc 'game:primary' (no payload)
main GameController.primary()
  1 state=checking   VersionService.getMeta(selected)   (cache if offline)
                     InstallationService.status(id) → diagnose
                     JavaService.resolve(id)
                     await SessionService.launchSession() for the local or MC World nickname
  2 state=installing (only if Java missing or game not 'installed')
                     JavaService.ensure(...)            step:'java'
                     InstallationService.install(...)   step:'game'
  3 state=checking   re-diagnose; must be 'installed' or error INSTALL_INCOMPLETE
  4 state=launching  LaunchService.start({versionId, java, session})
  5 state=running    stdout/stderr → DiagnosticsService game log + ring buffer → 'game:log' events
  6 on exit          idle or error(GAME_CRASHED with exit code and last 20 log lines available)
Each transition → 'game:state' event → renderer re-renders from the state object only.
```

The renderer holds no lifecycle logic: it renders `GameState` and calls controller methods. That is what keeps cancel/retry consistent (spec §7).

### 5.3 IPC contract (`src/shared/ipc.ts`)

Invoke channels (renderer → main). Every payload has a Zod schema; handlers call `schema.parse` and reply `{ ok: true, value } | { ok: false, error: PublicError }`. Main never throws raw errors across IPC.

| Channel | Payload | Result |
| --- | --- | --- |
| `app:info` | — | `{ version, platform, arch, totalMemoryMb }` |
| `settings:get` / `settings:update` | — / `SettingsPatch` | `Settings` |
| `versions:list` | `{ includeUnverified: boolean }` | `VersionList` |
| `game:state` | — | `GameState` |
| `game:primary`, `game:install`, `game:cancel`, `game:stop`, `game:retry`, `game:refresh` | — | `void` (`refresh` = `CHECK`, also dismisses an error) |
| `java:detect` | — | `JavaProbe[]` |
| `java:validate` | `{ path: string }` (absolute, ≤ 1024 chars) | `JavaProbe` |
| `session:get` / `session:setNickname` | — / `{ nickname: string }` (`/^[A-Za-z0-9_]{3,16}$/`) | `SessionSummary` |
| `dialog:pickJava` / `dialog:pickGameDir` | — | `string \| null` (native dialog in main) |
| `shell:openGameDir` / `shell:openLogsDir` | — | `void` |
| `diag:collect` | — | `string` (redacted report; renderer copies with `navigator.clipboard`) |
| `diag:recentLog` | `{ lines: number (1–2000), source?: 'game' \| 'launcher' }` (default `game`) | `string[]` |
| `wardrobe:list` | `{ accountId, kind: 'skins' \| 'capes', cursor: string \| null }` | `WardrobePage` (§17) |
| `wardrobe:texture` | `{ accountId, kind, id, revision }` | `WardrobeTexture` (PNG as a `data:` URL) |
| `wardrobe:select` | `{ accountId, kind, id: UUID \| null, previousId: UUID \| null }` | `WardrobeSelection` |

Push channels (main → renderer): `game:state` (`GameState`), `game:log` (batched `string[]`, ≤ 4 batches/s), `session:changed` (`SessionSummary`).

`game:log` lines are final text: the game's log4j events arrive as `[LEVEL] logger: message` and every stderr line is prefixed with `[stderr] ` (the journal uses those markers for its severity filter); lines are already redacted.

The preload exposes exactly the object typed as `LauncherBridge` in `shared/ipc.ts` (e.g. `launcher.game.primary()`, `launcher.on.gameState(cb) → unsubscribe`). It never exposes `ipcRenderer` itself.

## 6. Authentication, download and launch

### 6.1 Player selection and Minecraft session

- **Nickname-only play.** `ProfileService` stores the editable local nickname in settings and validates it with `/^[A-Za-z0-9_]{3,16}$/`. A missing nickname opens the nickname dialog before downloading the game.
- **MC World sign-in.** `McWorldApi` opens the site in the system browser with public client `mc-world-launcher` and scope `launcher:profile launcher:wardrobe` (one consent for everything the launcher uses, since 0.18.1). The client uses S256 PKCE and a separate random state. The ephemeral listener accepts HTTP only at `127.0.0.1:<port>/callback` with a port from 1024 through 65535. It verifies the returned state and, when present, the exact issuer `https://mc-world.egorka.fun`. It closes after a matching response, cancellation or three minutes. The token exchange uses the original redirect URI and verifier. See [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html).
- **Account data.** `McWorldAccounts` gives each saved profile a local ID. The site returns the nickname, display name and avatar. `AccountStore` saves the current selection, profiles and refresh tokens in `accounts.json`, with Electron `safeStorage` encrypting the tokens. A 15-minute access token lives in memory. The Electron single-instance lock protects the store before the main process opens it. Refresh calls share one request per account. Before sending a one-time refresh token, the launcher marks it as potentially spent using a flushed temporary file and an atomic rename. It saves the rotated token with a second atomic rename before using the new access token. A missing response leaves the prior token marked as potentially spent across restarts. The account prompts for sign-in and can still launch with its cached nickname. Expiry is fixed at 30 days from sign-in. An expired or rejected grant needs a new sign-in. On logout the launcher removes the local record and posts the latest refresh token and `token_type_hint=refresh_token` to `/oauth/token` with the client ID.
- **Account identity.** The launcher matches repeat sign-ins by a hash of the stable account ID embedded in MC World's refresh tokens. On startup it derives that hash for older records using the encrypted tokens, keeps the newest usable grant per account and carries the current selection over to the surviving record.
- **Launch.** `SessionService.launchSession()` fetches `GET /api/launcher/me` for the selected account right before launch. The last saved nickname is used during connectivity or site failures. A null nickname prompts the player to choose it at `/player` and recheck. Both modes pass Minecraft `gameProfile: { name, id: uuid }`, `userType: 'legacy'` and a fixed placeholder access token. The UUID is the vanilla UUID v3 of `OfflinePlayer:<name>`. Only single player and servers with `online-mode=false` accept this session.
- **Renderer.** Session IPC exposes the nickname, UUID, account labels, selection and sign-in state. The preload bridge offers fixed account actions. The renderer and Minecraft receive no OAuth tokens.

### 6.2 Version metadata (FR-02)

- Source: `https://piston-meta.mojang.com/mc/game/version_manifest_v2.json` via `getVersionList({ remote: <that url> })` from `@xmcl/installer`. The `remote` is required: the default is the v1 manifest, which has no `sha1` (SPIKE.md, problem 3).
- Cache: raw manifest JSON written to `userData/cache/version_manifest_v2.json` with `fetchedAt`. Network failure → cached copy with `source: 'cache'`. Neither → `MANIFEST_UNAVAILABLE`.
- List: `type === 'release'` only (snapshots excluded). `supported = SUPPORTED_VERSIONS.includes(id)`. By default only supported versions are returned; `includeUnverified` (Settings → "Показывать непроверенные версии", default off) returns all releases, marked `supported: false`.
- Per-item install status comes from `InstallationService.status`, computed lazily for the selected version and for versions present in `gameDir/versions/`.
- Version JSON per id is downloaded by the installer and verified by the SHA-1 in the manifest.

### 6.3 Installation (FR-03)

`adapters/xmcl/installer.ts` composes the 6.x primitives. These are the calls proven in the S01 spike (docs/SPIKE.md):

```ts
const folder = MinecraftFolder.from(gameDir)
// one runtime and one ProgressTrackerMultiple per stage; the tracker gives bytes, onEvent only gives task start/end/retry
const runtime = () => createDefaultNodeInstallRuntime({ signal, tracker: new ProgressTrackerMultiple() })
// stage 1: version json
await executeInstallManifest({ schemaVersion: 1, tasks: [{ id: 'version-json', type: 'files',
  files: [resolveMinecraftVersionJsonInstallFile(meta, folder)] }] }, runtime(), { signal, onEvent, attempts: 3 })
let resolved = await Version.parse(folder, meta.id)          // @xmcl/core
// stage 2: asset index (hash layout: diagnoseInstallation expects assets/indexes/<sha1>.json, XMCL links <id>.json)
await executeInstallManifest(resolveAssetMetadataInstallManifest(resolved, folder, { useHashForAssetsIndex: true }), runtime(), { signal, onEvent, attempts: 3 })
resolved = await Version.parse(folder, meta.id)
// stage 3: client jar + libraries (incl. natives) + asset objects, in one manifest
const files = [resolveMinecraftJarInstallFile(resolved), ...resolveLibraryInstallFiles(resolved.libraries, folder),
               ...await resolveAssetObjectInstallFiles(resolved, folder, { useHashForAssetsIndex: true })].filter(Boolean)
await executeInstallManifest({ schemaVersion: 1, tasks: [{ id: 'game-files', type: 'files', files }] }, runtime(), { signal, onEvent, attempts: 3 })
```

- Integrity: every `InstallFile` carries the SHA-1 from Mojang metadata; the runtime validates after download and skips files that already validate (FR-03 "skip valid files", spec §11 "second launch reuses files").
- Status: `diagnoseInstallation(resolved)` from `@xmcl/installer`; `undefined` → `installed`, any issue → `partial`, no version JSON → `missing`.
- Progress: bytes come from the `ProgressTrackerMultiple` of each stage (`progress` / `total`, polled or sampled), phases from which stage runs, and `totalFiles` from the length of the file list; `onEvent` only reports task start/end and retries. They are mapped to `InstallProgress { phase, doneBytes, totalBytes, doneFiles, totalFiles }`. If byte totals are unknown, the UI shows file counts.
- Cancellation: one `AbortController` per install. Abort → in-flight downloads stop; files already validated stay; partially written temp files are discarded by the runtime. Retry re-runs the same manifests, which skip valid files.
- Only official hosts are contacted: `piston-meta.mojang.com`, `piston-data.mojang.com`, `libraries.minecraft.net`, `resources.download.minecraft.net`, `launchermeta.mojang.com`. No mirrors in v0.1 (an `apiHost` override exists in XMCL; we do not set it). Nothing from Mojang is bundled in the app (FR-03).
- Never deletes anything under `gameDir` except files XMCL replaces because their checksum failed. `saves/`, `screenshots/`, `resourcepacks/`, `options.txt` are never touched (spec §8).

### 6.4 Java (FR-04)

1. Requirement: `resolved.javaVersion` (`{ component: 'java-runtime-delta', majorVersion: 21 }` for 1.21.1).
2. Preference from settings: `{ mode: 'auto' } | { mode: 'custom', path }`.
3. `auto`: look for a managed runtime at `runtimesDir/<component>/` first; then `scan()` (`getPotentialJavaLocations` + `scanLocalJava`), accept the first probe with `major === required` and `arch === process.arch` (on macOS arm64, an x64 JVM is rejected because LWJGL natives would not match). If none: install the Mojang runtime with `createJavaRuntimeInstallWorkflow({ target, destination: runtimesDir/<component> })` where `target` comes from `fetchJavaRuntimeManifest()` for platform key `mac-os-arm64` (Apple Silicon) or `mac-os` (Intel); the mapping function also knows `windows-x64` and `linux` so later ports only add tests.
4. `custom`: `probe(path)`; wrong major → `JAVA_WRONG_VERSION`, wrong arch → `JAVA_WRONG_ARCH`, not executable → `JAVA_INVALID`. Custom Java is never auto-replaced; the error tells the user to switch back to "Автоматически".
5. `probe` runs `java -XshowSettings:properties -version` with a 10 s timeout and parses `java.version` and `os.arch` from stderr. macOS executable path inside a Mojang runtime is `<runtimes>/<component>/jre.bundle/Contents/Home/bin/java` (confirmed in S01; `java.version` has four parts, e.g. `21.0.13.1`).

### 6.5 Launch (FR-05)

```ts
const proc = await launch({
  gamePath: gameDir, resourcePath: gameDir, version: versionId, javaPath,
  minMemory: Math.min(1024, maxMb), maxMemory: settings.memoryMb,
  gameProfile, accessToken, userType: 'mojang',
  launcherName: 'mc-world-launcher', launcherBrand: 'MC World',
  extraExecOption: { detached: false },
})
const watcher = createMinecraftProcessWatcher(proc)
```

- Prerequisites are validated before `launch` (installed status, Java probe, session present); `launch` also runs XMCL's own prechecks (natives extraction, version JSON).
- One `GameProcessHandle` at a time in `LaunchService`; `start` while running throws `ALREADY_RUNNING`.
- Game output → `logs/game-latest.log` (rotated per launch, keep 5) and an in-memory ring buffer of 2000 lines for the journal. Note (S01): the game writes its log to stdout as multi-line log4j XML events, so the launcher assembles events and writes `[LEVEL] logger: message` lines instead of splitting raw lines.
- `stop`: SIGTERM (`proc.kill()`), after 10 s `SIGKILL`.
- Exit: code 0 or user-requested stop → `idle`; otherwise `GAME_CRASHED` with the exit code. `watcher.on('error')` (process never started) → `LAUNCH_FAILED`.
- Closing the launcher while the game runs: the game keeps running (it is a separate process). The launcher asks for confirmation only if an install is in progress.

## 7. Data isolation and paths (spec §8)

All paths derive from `app.getPath('userData')`, so a later Windows port gets `%APPDATA%\MC World Launcher\…` without code changes.

| What | macOS |
| --- | --- |
| Launcher config (`electron-store`, `config.json`) | `~/Library/Application Support/MC World Launcher/config.json` |
| Launcher logs | `…/MC World Launcher/logs/launcher.log` (+ `game-*.log`) |
| Metadata cache | `…/MC World Launcher/cache/` |
| Java runtimes | `…/MC World Launcher/runtimes/<component>/` |
| Game directory (default, user-changeable) | `…/MC World Launcher/game/` |

- `app.setName('MC World Launcher')` before `app.getPath('userData')` is read.
- The game directory is a sibling of config, so config and game files stay separate.
- `paths.ts` refuses (error `GAME_DIR_FORBIDDEN`) a game directory equal to or inside the official launcher's `~/Library/Application Support/minecraft` or TLauncher's `~/Library/Application Support/tlauncher` (the list also holds the Windows equivalents `%APPDATA%\.minecraft` and `%APPDATA%\.tlauncher` so the check is ready for a later port). This guarantees spec §8 "never modify existing installations".
- Nothing in the app deletes directories. "Repair" is the same install pass with checksum validation.

## 8. Diagnostics and redaction (FR-07)

- `fileLogger` writes JSON lines to `launcher.log` (rotate at 5 MB, keep 3). Every message and data object passes through `redact()` before writing.
- `redact()` replaces: values of keys matching `/token|secret|authorization|password|refresh|(user|device|auth|verification)[_-]?code/i` (a bare `code` is not matched: it would hide error codes and mangle `commons-codec` paths); JWT-shaped strings (`/eyJ[\w-]+\.[\w-]+\.[\w-]+/`); the `--accessToken <x>` argument in launch command lines; the user's home path with `~`. Unit-tested with real-shaped samples.
- XMCL's generated launch arguments are logged only after redaction.
- `diag:collect` produces a text block: launcher version, OS + arch, total memory, selected version, install status, Java path/version/arch, memory setting, game dir (home → `~`), last state + error code, last 50 lines of launcher log and last 100 lines of game log, all redacted.

## 9. Error model

`src/shared/errors.ts` defines `ErrorCode` and `PublicError { code; message /* short English fallback; the UI picks Russian copy by code */; details?: string /* technical, redacted */; params?: Record<string, string | number> /* e.g. { code: 1 }, { required: 21, found: 17 } for the copy */ }`. S02 added the codes `CANCELLED` (install aborted) and `INVALID_INPUT` (IPC payload failed validation). Adapters throw `LauncherError(code, cause)`; `toPublicError(e, t?, redact?)` (message lookup and redaction are injected so shared code stays free of i18n and S09) maps unknown exceptions (by `errno` and XMCL error classes) to codes:

| Code | Typical cause | Mapping hint |
| --- | --- | --- |
| `NETWORK_OFFLINE` | `ENOTFOUND`, `ECONNREFUSED`, `ETIMEDOUT`, undici `UND_ERR_CONNECT_TIMEOUT` | |
| `MANIFEST_UNAVAILABLE` | offline and no cache | |
| `DOWNLOAD_FAILED` | HTTP ≥ 400 after retries | |
| `CHECKSUM_MISMATCH` | file still invalid after 3 attempts | |
| `DISK_FULL` | `ENOSPC` | |
| `PERMISSION_DENIED` | `EACCES`, `EPERM` | |
| `GAME_DIR_FORBIDDEN` | game dir inside official/TLauncher dir | §7 |
| `INSTALL_INCOMPLETE` | diagnose still reports issues after install | |
| `JAVA_NOT_FOUND`, `JAVA_INVALID`, `JAVA_WRONG_VERSION`, `JAVA_WRONG_ARCH`, `JAVA_DOWNLOAD_FAILED` | FR-04 | |
| `NICKNAME_REQUIRED` | Play pressed with no saved valid nickname | §6.1 |
| `NICKNAME_INVALID` | nickname fails `/^[A-Za-z0-9_]{3,16}$/` | §6.1 |
| `ALREADY_RUNNING` | duplicate launch | |
| `LAUNCH_FAILED` | process failed to start | |
| `GAME_CRASHED` | non-zero exit | |
| `UPDATE_FAILED` | non-zero exit before the game was up, at the first start after an update of the mods that can be taken back | goes before `MOD_FAILED`, §21 |
| `MOD_FAILED` | non-zero exit before the game was up, and its log names exactly one mod of the player | `params.name`, §20 |
| `SETTINGS_INVALID` | Zod failure | |
| `UNKNOWN` | anything else | always shows "Скопировать диагностику" |

Messages per code are in DESIGN.md §6.3.

## 10. Packaging and distribution

`electron-builder.yml`:

- `appId: fun.egorka.mcworld.launcher`, `productName: MC World Launcher`, `artifactName: MC-World-Launcher-${os}-${arch}.${ext}` (v0.2: stable names without a version, e.g. `MC-World-Launcher-mac-universal.dmg`; v0.1 had the version in the name).
- macOS (as built in v0.2): targets `dmg` and `zip`, both `arch: universal` (one app with arm64 + x86_64 code, about 220 MB; v0.1 built two separate arm64/x64 packages, which is no longer so), `category: public.app-category.games`, `hardenedRuntime: true`, entitlements allowing JIT for Electron. Signing and notarization run only if `CSC_LINK` / `APPLE_ID` secrets exist; otherwise the `afterSign` hook ad-hoc signs the whole bundle (`MCWL_ADHOC_SIGN=1`, set by `pnpm dist:mac` and by CI when no certificate exists). `pnpm dist:mac` sets `CSC_IDENTITY_AUTO_DISCOVERY=false`, `pnpm dist:mac:signed` leaves discovery on. Only `@xmcl/*`, `electron-store`, `semver`, `yaml` and `zod` are runtime `dependencies`; `build/mac-apply-update.sh` ships in Resources (`extraResources`).
- Windows and Linux targets are not configured in v0.1 (owner: macOS first). Adding them later is a packaging + CI change plus a manual smoke test; the code does not need restructuring.
- `asar: true`; `@xmcl/*` are pure JS, so no `asarUnpack` is expected; verify in step 16.
- Icons generated from MC World's `public/mc-world-icon.png` (512×512) into `resources/icon.icns`, `resources/icon.ico`.

CI (`.github/workflows/`):

- `ci.yml` on pull request and push to `main`: runner `macos-14` (arm64); `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`. Network integration tests run in a separate job allowed to fail on transient network errors.
- `release.yml` on tag `v*` (v0.2): one `macos-latest` job builds the universal app, checks it and uploads the four release files; a second job publishes the release (see §14.1). The v0.1 two-architecture matrix is gone.

Distribution: GitHub Releases of the launcher repository; MC World's MC-Launcher button would later link to a download page (MC World change is out of scope for this phase; Question 6).

No auto-update in v0.1 (spec §12). v0.2 adds a purpose-built updater: §14.3.

## 11. Questions for the owner

Each has a recommended default; the plan is written with the default.

1. **How does a player get a session?** Enter a nickname or select a saved MC World account. The launcher derives the Minecraft offline UUID from the current name. See §6.1.
2. **UI language.** The spec is in English; MC World's AGENTS.md says the interface is Russian and the site is Russian. **The owner confirmed (2026-12-04): Russian UI only**, with all strings in `i18n/ru.ts` so English can be added later. DESIGN.md lists English equivalents for reference.
3. **Code signing.** Unsigned macOS apps are blocked by Gatekeeper (on macOS 15+ the user must go to System Settings → Privacy & Security → "Open Anyway"), which kids cannot get past alone. **The owner confirmed: unsigned builds first** with README instructions for a parent; signing and notarization (Apple Developer ID, $99/year) are wired in CI behind secrets so it can be switched on later.
4. **Hero art.** The spec asks for a "Minecraft landscape hero". Mojang screenshots and textures carry licensing questions. **The owner confirmed: an original pixel landscape drawn in CSS/SVG** in the style of the MC-Launcher button on the site (grass, dirt, sky), shipped as `renderer/assets/hero.svg`, swappable for art the owner provides (e.g. a wide version of the MC World logo background).
5. **Which version is validated first?** The spec says 1.21.1. MC World's commands target Java 1.21.5+ (catalogs on 26.1.2 / 26.3; current release is 26.3, which needs Java 25 `java-runtime-epsilon`). **The owner confirmed: validate 1.21.1 first, then 26.3**; add 26.3 to `SUPPORTED_VERSIONS` as the first follow-up after it passes the same manual checks, because kids using MC World commands need 1.21.5+. **v0.2:** the owner verified 26.3; it becomes supported and the default for new installs (PLAN-v0.2 V01).
6. **Distribution channel.** **The owner confirmed: GitHub Releases** of `egorka-dino/mc-world-launcher` (repository visibility is the owner's call; a private repo makes downloads require GitHub sign-in). Changing the MC World button to link to the download is a separate MC World task. **v0.2:** the repository is made public (after the pre-publication check, PLAN-v0.2 P0) and its own Releases are the download and update source; the site button change is PLAN-v0.2 V08.
7. **App icon.** The MC World logo contains a creeper. **The owner confirmed: use the MC World logo** as the app icon for v0.1, since it is already the site's public icon.
8. **Target OS.** Resolved by the owner on 2026-12-04: macOS first; Windows/Linux not planned now. The spec's Windows smoke test and Windows artifacts (§10, §11) are therefore out of v0.1 acceptance. **v0.2 (the owner):** still macOS only; Windows comes first among other systems, but only after the macOS feature set is approved as the first version.
9. **Spec file.** `spec.md` is untracked in the main checkout. This branch commits an identical copy at `spec.md`. **Default: keep it tracked**; when merging, delete or move the untracked copy in the main checkout first, or Git will refuse the merge.

## 12. Risks

| Risk | Likelihood / impact | Mitigation |
| --- | --- | --- |
| `@xmcl/installer` 6.x is new (6.4.0 released 2026-11-28); API differs from most online examples (`installTask` is gone) | Medium / medium | Spike (PLAN step 1) proves the exact calls on macOS arm64 before any UI work; versions pinned by lockfile; adapter isolates XMCL from the rest. |
| `electron-store` 12 is ESM-only; sandboxed preload scripts must be CommonJS | Medium / low | `"type": "module"` for main; electron-vite preload output forced to CJS (`build.rollupOptions.output.format: 'cjs'`, file `index.cjs`). Proven in step 0. |
| Offline sessions are rejected by online-mode servers and show no skins | Certain / low for v0.1 (single player and offline servers only) | Stated in the UI hint and README known limitations. |
| Unsigned builds blocked by Gatekeeper | High / medium | README parent instructions; CI ready for signing (Q3). |
| Apple Silicon: x64 Java or x64 natives | Low with Mojang runtime / high if it happens | Arch check on every Java probe; Mojang `mac-os-arm64` runtime by default; spike verifies LWJGL arm64 natives for 1.21.1. |
| Large first download (about 1 GB incl. Java: game 948 MB on disk, runtime 105 MB; measured in S01) on slow home Wi-Fi | Medium / medium | Byte progress + file counts, cancel/resume, retries with backoff; second run downloads nothing. |
| Mojang endpoint changes | Low / high | Endpoints only in the XMCL adapter; manifest cache keeps installed versions playable. |

## 13. Extension points (spec §9), deliberately not built

- `MinecraftInstaller` adapter: Fabric/Forge/NeoForge use XMCL's `createFabricInstallWorkflow` etc. behind the same interface. (v0.4: Fabric is installed for skins from pinned profiles instead, §16.)
- `SUPPORTED_VERSIONS` + `gameDir` per profile: multiple instances later turn the single profile into a list.
- `GameController` methods are plain async functions: CLI/MCP/AI control can call them without the UI.
- Launcher updates: built in v0.2 as a small purpose-built updater (§14.3), not electron-updater (ad-hoc signatures cannot satisfy Squirrel.Mac).

No code for these exists in v0.1.

## 14. v0.2 additions (design; implementation order in [PLAN-v0.2.md](PLAN-v0.2.md))

### 14.1 Packaging and releases

- One **universal** macOS build (`arm64` + `x86_64` in one app), ad-hoc signed by `build/adhoc-sign.cjs` whenever no Developer ID is configured, including in CI. Stable asset names: `MC-World-Launcher-mac-universal.dmg`, `…-mac-universal.zip`, `latest-mac.yml`, `update-manifest.json`, `update-manifest.json.sig`, `SHA256SUMS.txt`.
- `release.yml` on tag `v*` (a manual run is a dry run from `main`; it never publishes). Job `build` (environment `release`): the commit must be an ancestor of `origin/main`, the tag must equal the `package.json` version, then typecheck/lint/test, the production-bundle check on `out/`, and only then the optional Apple signing secrets and `electron-builder`; the result is verified (`scripts/verify-release-assets.mjs`: every file of `latest-mac.yml` with its size and SHA-512; `scripts/verify-mac-app.sh` on the app **extracted from the zip** and on the dmg's app: signature, id, both architectures, version, URL scheme, helper script, no e2e hooks in `app.asar`, update public key present). Job `release` (tag pushes only, environment `release`, `contents: write`): the tag still points at the built commit, a leftover draft of a failed run is replaced and an existing release refused (API errors fail the run, they are not read as "absent"), `scripts/sign-update-manifest.mjs` signs the manifest (the only step that sees `MCWL_UPDATE_SIGNING_KEY`), `gh release create --verify-tag --draft`, the draft's asset list is checked, then it is published (`--draft=false --latest`) so the updater and the site see it at once. Every action is pinned to a commit SHA. Trust model and the GitHub settings: [RELEASE-SECURITY.md](RELEASE-SECURITY.md).

### 14.2 Opening the launcher from a link

- Scheme `mcworld-launcher` (PLAN-v0.2 D6), declared in `Info.plist` through electron-builder `protocols`. `src/main/deepLink.ts` (platform-free) parses it; in v0.2 every valid link means only "show and focus the launcher" (D7). macOS delivers it through `open-url`, registered before `ready`; the existing single-instance lock keeps one process. The URL never reaches the renderer, IPC, navigation, `openExternal` or the log.
- A future Windows port adds `app.setAsDefaultProtocolClient` and the `second-instance` argv path; the parser does not change.
- **Join links** start the game on one server without another click. One module, `src/shared/joinLinks.ts`, writes and reads them for the launcher and for the coordinator, which serves the HTTPS pages (messengers do not make custom schemes clickable):

  | Server | Page | Launcher |
  |---|---|---|
  | own, friend's | `/j/<CODE>?play=1` | `mcworld-launcher://friends/join?code=<CODE>&play=1` |
  | MC World | `/play/world/<id>` | `mcworld-launcher://play/world?id=<id>` |
  | any other | `/play/server/<host[:port]>` | `mcworld-launcher://play/server?address=<host[:port]>` |

  A link names a server and nothing else: unknown or repeated query keys make it invalid, and a loopback address is refused. The main process parses the URL and gives the renderer only the typed link; the log gets only its kind. `PlayScreen` waits for the settings, the nickname or account and the first check, then calls `join:play`. `src/core/services/JoinLinks.ts` picks the ordinary way to play (`playOwn`, `playFriend`, `playOnServer`, an external server), so waking, mods, versions, the question about unknown mods and the licence notice are the same as after a click on Play. The same link while it is already being opened does nothing; another one is refused with `ALREADY_RUNNING` before anything is added or downloaded.
- **Order of release:** the coordinator first, then the launcher. Until the coordinator is deployed `/play/…` is a 404 and `/j/<CODE>?play=1` is an ordinary invitation. Old invitations (`/j/<CODE>`) still only add the server. A launcher without join links opens its window for `play/…` and adds the server for `friends/join`.

### 14.3 Updates

- **Feed:** `https://github.com/egorka-dino/mc-world-launcher/releases/latest/download` (`UPDATE_FEED_URL` in `src/shared/release.ts`, same value as `publish.url` in `electron-builder.yml`); the launcher reads `latest-mac.yml` (version, file, size, SHA-512).
- **`UpdateService`** (main process, packaged builds only, platform-free): first check 15 s after start, then every 4 h, or on demand from Settings. States `idle`, `checking`, `downloading`, `ready{canApplyNow}`, `manual{url}`, `error{UPDATE_*}`; pushed on `update:state`; actions `update:check`, `update:apply`. Update errors never enter `GameState` and never block Play. Applying is refused while the controller is `installing`/`launching`/`stopping`; a running game is fine (separate process, adopted after restart). Platform work is behind a `PlatformUpdater` interface.
- **Why not electron-updater on macOS:** it hands the download to Squirrel.Mac, which requires the new bundle to satisfy the running app's designated requirement; for an ad-hoc signature that is the bundle's own hash, so every update fails.
- **Signed manifest.** After the feed says a newer version exists and before anything is downloaded, the launcher fetches `update-manifest.json` and `update-manifest.json.sig` from the same release (redirects only over HTTPS to the feed's host or GitHub hosts; bodies read with a size limit) and verifies the ed25519 signature with the embedded public key (`src/main/update/manifest.ts`, `src/shared/updateKey.ts`). The manifest (version, zip name, size, SHA-512) must agree with the feed. Missing or invalid → `UPDATE_CHECK_FAILED`, nothing is downloaded. The download then uses the **manifest's** size and hash.
- **`macZipUpdater`:** `canUpdateInPlace` resolves `process.execPath` with `realpath` and takes the bundle from the structure `<bundle>.app/Contents/MacOS/<executable>` (never "the first `.app` component"), reads `CFBundleIdentifier`/`CFBundleExecutable` and requires them to be the launcher's, refuses translocated copies, `/Volumes`, a non-writable bundle or folder, and a bundle that overlaps the data folder, the updates folder or the game folder. The zip is streamed with `stream/promises.pipeline` through a size/hash meter (a write error is an ordinary rejection, partial files are deleted), limited to 1 GiB announced; `zipinfo -t` bounds the entry count and the extracted size before `ditto -x -k`; afterwards the folder must hold exactly one app, no special files, no link leaving the folder, `du` within the limit; then `codesign --verify --deep --strict`, bundle id, version and architectures. Older staged downloads are deleted when a newer version is downloaded.

### 14.4 As built (v0.2)

- Files: `src/shared/{release,update}.ts` (constants, `UpdateState`, `UPDATE_*` codes), `src/main/update/{feed,UpdateService,manualUpdater,macZipUpdater,feedUrl}.ts`, `build/mac-apply-update.sh`; IPC `update:state|check|apply` and push `update:state`; UI in `UpdateBanner.tsx` and the Settings «Лаунчер» row. Dependencies added: `yaml` and `semver` (exact versions).
- The feed file URLs must be on the feed's own origin; a prerelease or a not newer version is never offered. After a rollback the same version is retried automatically at most twice (state in `<userData>/updates/state.json`).
- **Handoff (`apply`).** Re-checks everything right before it starts (install target as above, the staged app re-verified), takes the **cross-instance lock** (`updates/lock/`, a directory holding the owner's pid; a dead owner's lock is taken over), writes the marker `updates/state.json` atomically (`pending: {txid, from, to, bundle}`), copies the helper to `updates/apply.sh` and starts it detached with a fixed environment, **waiting for the `spawn` event** (a failure releases the lock and restores the marker). `UpdateService` first asks the game controller again (`installing`/`launching`/`stopping` → refused), then sets `applying`, from which the IPC handlers refuse Play/Install/Retry; a blocked install (`UpdateBlockedError`) falls back to the manual download. Quit: `before-quit` is paused once, `applyOnQuit` completes (or fails) and then the quit continues; no handoff happens during an install, so the close guard cannot cancel a quit after the helper started.
- **Helper `build/mac-apply-update.sh`** (`apply`, `recover`, `finalize`). `apply` validates its arguments (canonical absolute paths, protected folders, staged app inside `updates/`), waits for the launcher's pid (30 s), takes over the lock, re-checks writability and the installed bundle, then **copies the staged app next to the installed one** (`.<name>.mcwl-new-<txid>.app`, same volume), verifies the copy (`codesign`, id, version, executable), writes the journal (`updates/journal`: txid, state, cur, bak, new, from, to) and renames installed → `.<name>.mcwl-old-<txid>.app`, copy → installed; a failure after the first rename restores the backup. With relaunch it opens the new app and waits up to 120 s for `updates/confirmed-<txid>`; without confirmation (or if `open` fails) it kills the new instance (pid from `started-<txid>`) and restores the previous version. The backup is deleted **only after a confirmation**. `recover` decides from the filesystem, not from the running version: nothing replaced → clean up; installed path empty and backup present (interrupted between the two renames) → the backup is moved back; both present → installed, waiting for confirmation; a live lock owner → `busy`, nothing touched. `finalize` deletes the backup after `confirmed-<txid>` exists.
- **After a start.** `startup()` runs `recover` (outcome `none|busy|rolled-back|installed|stuck`), counts a failed attempt for `rolled-back`/`stuck`, logs `update applied A → B` when the new version runs and nothing is left, and for `installed` waits: the copy that was installed (same bundle path) writes `started-<txid>` and, when its window has loaded and stayed up for 4 s, `confirmed-<txid>` (`confirmHealthy`), after which the backup is removed. Another copy sharing the data folder never confirms and never deletes anything. Without relaunch (update applied on quit) the same confirmation happens at the next normal start; a new version that crashes before it can confirm cannot undo itself in that mode (documented in KNOWN_LIMITATIONS).
- **Local update test.** `electron-vite build --mode e2e` defines `__MCWL_E2E__`; only then `MCWL_UPDATE_FEED_URL` (feed), `MCWL_E2E_USER_DATA`, `MCWL_E2E_DEBUG_PORT`, `MCWL_E2E_AUTO_APPLY=1` and `MCWL_E2E_SHOTS=<dir>` and `MCWL_E2E_UISHOTS=<dir>` are read (`src/main/update/feedUrl.ts`). A release build contains none of these names (`production-bundle.test.ts` builds with all of them set, and CI runs it on `out/` and the packaged `app.asar`). The feed must also serve `update-manifest.json` and `.sig`: sign a local 0.2.1 with `scripts/sign-update-manifest.mjs <dist> 0.2.1 --key-file <pem>`. Procedure: package 0.2.0 and 0.2.1 with `electron-builder --mac --universal -c.directories.output=<dir> -c.extraMetadata.version=<v>`, unzip 0.2.0 into a scratch "Applications" folder, serve the 0.2.1 output folder with any static HTTP server, set the variables with `launchctl setenv` (so a relaunch through `open` inherits them), open the app and watch `logs/launcher.log` and `logs/update.log`.

## 15. MC-World servers (item #61)

The launcher lists the servers marked on MC-World and joins one in one click. Minecraft uses its offline session on these servers (`online-mode=false`).

- **Source.** `GET https://mc-world.egorka.fun/api/launcher/servers` (`SERVERS_URL` in `src/shared/servers.ts`) → `{ servers: [{ id, name, address, port|null, version|null, status: online|offline|starting|unknown, players: {online,max}|null }] }`. `HttpServerListSource` (10 s timeout, JSON content type required, 256 KiB cap) and `parseServerList`: an entry that fails validation is skipped, not the whole list. `address` must be a host name (underscores allowed, as in `Geyser_craft.exaroton.me`) or IPv4 and never start with `-`, because it reaches the game's command line; it is lower-cased. Unknown statuses read as `unknown`. Names lose control characters and are cut to 64 characters. `version` is free text (`26.3 (0.20.1)`); `minecraftVersionOf` extracts the game version for the mismatch warning.
- **`ServerServiceImpl`** (`src/core/services/ServerService.ts`): `refresh()` (single flight; on failure the saved list stays, `failed: true`), `state()`/`onChange` (`ServerListState`: servers, `source: network|cache|null`, `fetchedAt`, `loading`, `failed`), `find(id)`, `syncGameDir(gameDir)`. The last good list is `cache/servers.json`, read once at start so the section fills immediately. Main refreshes at start, the renderer on window focus (list older than 60 s) and from the refresh button.
- **servers.dat.** Before **every** launch (`GameController.doLaunch`, before the process starts; a failure is logged, never fatal), `syncGameDir` merges the list into `<gameDir>/servers.dat` (`src/adapters/minecraft/serversDat.ts`, codec `nbt.ts`: uncompressed NBT, Java modified UTF-8, all tag types, byte-exact round trip). Identity is the normalized address (case-insensitive, `:25565` = no port), because the game rewrites the file with only its known keys. The launcher remembers per game folder which addresses it wrote (`managedServers` in the settings store). Merge: MC-World entries first in site order, an existing entry updated in place (name, address, `hidden` → 0, other keys such as `icon` and `acceptTextures` kept), duplicates collapsed; entries the launcher wrote earlier that the site no longer lists are removed; everything else (the player's servers) is kept in order. No list at all (never fetched, no cache) → the file is not touched. A file that does not parse is left as it is. Writes go through a temp file and `rename`, with the previous file copied to `servers.dat_old` (as the game does); an unchanged result is not written.
- **Join.** `game:playServer {serverId}` → `GameController.playOnServer` → the normal Play flow (check, install, launch) with a join target `{host, port}` kept until the next play request (so "Повторить" after a failure joins again). `XmclGameLauncher` resolves the version JSON and passes `--quickPlayMultiplayer host:port` when it declares the `is_quick_play_multiplayer` feature (1.20+, incl. 26.3 and 1.21.1), else `--server`/`--port`. The address is logged (`--quickPlayMultiplayer` is on the log allow-list).
- **IPC.** Invoke `servers:state`, `servers:refresh`, `game:playServer` (payload `{ serverId: string(1..128) }`, strict); push `servers:state`. The renderer still makes no network requests.
- **Player names.** When the current player is signed in, the main process fetches `GET /api/launcher/servers/{id}/players` with that account's bearer token for each online server. The renderer requests names every 30 seconds while visible. The main process enforces the same minimum interval across account switches and honors the site's `Retry-After` on HTTP 429. Results for a previous selection are excluded. Counts work independently, including in nickname-only mode. Player name lists stay in memory.
- **Local test.** In `--mode e2e` builds only, `MCWL_SERVERS_URL` replaces the site URL (`resolveServersUrl` in `src/main/update/feedUrl.ts`); release bundles contain neither the name nor the switch (`production-bundle.test.ts`).

### 15.1 Third-party servers

`ExternalServers` (`src/core/services/ExternalServers.ts`) owns the tab «Внешние». An address in the form of `parseServerAddress` (same `HOST` rule as the site's servers, IDN → ASCII, `:25565` = no port) identifies a server.

- **Two lists, one truth.** `servers.dat` is the truth for everything done in the game. The store key `externalServers` keeps `own` (added in the launcher), `known` (per address: chosen version, last play, last version, `joined`/`refused`) and `folders` (per game folder: `written`, and `removed`/`renamed` that could not be written yet). The pure `reconcile()` brings them together: in `written` but no longer in the file → removed in the game, so the launcher forgets it; in `removed` → its entries are taken out; own and not in the file → appended. A missing file is not a removal. A file that does not parse is not touched (`failed`).
- **When.** At start, on refresh, on a change of the game folder, before every launch (after the MC World sync, §15) and after the game ends. While the game is active the file is only read, because the game holds its list in memory and would write over a change. `FileServersDat` runs one change at a time; entries that are not named in an edit keep their place and every key.
- **Not shown:** MC World's addresses, `hidden` entries (direct connections) and loopback addresses the player did not type in the launcher (own servers and tunnels to friends).
- **Status.** `src/adapters/servers/serverPing.ts`, main process only: SRV `_minecraft._tcp` for the default port, then Server List Ping. 5 s for everything, 128 KiB, a 64 × 64 PNG icon up to 48 KiB, every field checked by itself; an SRV target passes `HOST` too. Asked every 60 s while the tab is visible, at most 6 at a time. No login and no nickname.
- **Version.** `versionForServer` (`src/shared/protocolVersions.ts`): the protocol decides among the installable releases (selected → verified → named in the text → newest). A server that repeats the asked protocol but names one other release (ViaVersion) gets that release; an unknown protocol falls back to the text; no answer → the last known version → the selected one. The player's choice wins. `GameController.playAt` starts it without changing the selected version. 1.20+ gets the typed address (the game resolves SRV); older versions get the resolved one.
- **Licence.** `enforcesSecureChat: true` in the status is sent only by servers in online mode, so it marks the row before launch; its absence means nothing. There is no login probe: it would leave a nickname in the server's log, log in on servers without the check, and look like a bot. The game does not log why a login failed, so a refusal is inferred: the log had `Connecting to`, and the Quick Play record (`LauncherJoins`) has no join.
- **IPC.** `external:state|refresh|add|update|remove|play`, push `external:state`; payloads are strict and accept only normalized addresses.

## 16. MC-World skins (v0.4)

Players see the skins chosen on MC-World in game, their own and other players' (who also play through this launcher). The launcher only shows skins; they are chosen on the site.

**Research (2026-12-05).** [CustomSkinLoader](https://modrinth.com/mod/customskinloader) (GPL-3.0, maintained; 15.1 released 2026-10-11) ships one "Universal" jar for Fabric, Forge, NeoForge and Quilt. Its Modrinth listing covers every release from 1.21 to 26.3, it needs no Fabric API, and its config (`<gameDir>/CustomSkinLoader/CustomSkinLoader.json`) takes an ordered `loadlist` of skin sources, one of which is a "CustomSkinAPI" root. Checked in game on this Mac: Fabric Loader 0.20.1 + CustomSkinLoader 15.1 on 26.3 load a skin from a CustomSkinAPI root (the player's arm shows the test skin). So no own mod is written.

- **Site contract.** CustomSkinAPI root `https://mc-world.egorka.fun/api/skins/csl/` (`SKINS_CSL_ROOT`, `src/shared/skins.ts`): `GET <root><nick>.json` → `{ username, skins: { default|slim: <hash> }, cape? }`, 404 when the player has no skin; textures at `<root>textures/<hash>`. Heads: `GET /api/skins/head/<nick>.png?size=64`.
- **Pins.** `scripts/pin-skins.ts` (`pnpm pin:skins`) writes `src/shared/skinPins.generated.ts` with Fabric Loader 0.20.1 profiles for 1.21 through 26.4 and size, SHA-1 and SHA-256 for each file. Through 26.3, the launcher downloads CustomSkinLoader 15.1 from Modrinth. For 26.4, it copies the bundled build from [CustomSkinLoader PR #407](https://github.com/xfl03/MCCustomSkinLoader/pull/407), which handles the texture class changes. The bundle includes its source in `resources/bundled/skin-mods`. The launcher verifies each file's size and SHA-256 before use. A version without a profile runs vanilla.
- **Where it runs.** `GameController.doLaunch`, after the vanilla status check and Java, before servers.dat and the process start: `SkinService.prepare(versionId, gameDir)` (`src/core/services/SkinService.ts`) returns the version to start. The install/check flow, progress and status stay vanilla: Fabric is small (≈ 3.5 MB) and is fetched during «Запускаем…», with a 90 s limit.
- **Steps.** (1) Plan `mods/` (`planMods`, `src/core/skins.ts`). (2) Install missing or damaged libraries under `libraries/` and the selected mod under `mods/mc-world-*.jar`. (3) Only then write `versions/fabric-loader-0.20.1-<v>/<id>.json` (`fabricVersionJson`: `inheritsFrom` the vanilla version, every library as `downloads.artifact` with pinned path, URL, SHA-1 and size; fixed times, so the file only changes with the pins). (4) Write the CustomSkinLoader config (`cslConfig`): the player's other settings are kept, `loadlist` is always ours: `MCWorld` (CustomSkinAPI, our root), then `Mojang`. The mod rewrites the file on start, so it is set before every launch. (5) Remove unused managed jars and remember the managed names per game folder (`managedMods` in the store).
- **Never breaks vanilla.** The vanilla version JSON, jar, worlds and `options.txt` are untouched; Fabric is a separate version that inherits from it. Any failure (no network, hash mismatch, timeout) is logged (`skins: setup failed, starting vanilla`) and the game starts vanilla, without skins. Versions without a pinned profile start vanilla; the play bar says «Скины в этой версии пока не работают».
- **`mods/`.** Only jars named `mc-world-*` that this launcher wrote (in `managedMods`) are ever removed. Other files stay. If the player has their own CustomSkinLoader jar, ours is not added (two copies stop Fabric) and the config still points at MC-World.
- **Heads in the UI.** The active account shares one preview across the picker and wardrobe. `useAccountHead` fetches `/api/skins/head/<nick>.png?size=64` without using the browser's HTTP cache when the account or nickname changes, when the window regains focus, and when connectivity returns. A new sign-in creates a new local account ID, so a sign-in refreshes the preview even when the nickname and URL stay the same. Inactive picker rows and server player lists use ordinary image requests. Nickname-only play and load errors show a built-in pixel head. The renderer CSP permits images from MC World and limits cross-origin fetches to the heads endpoint path.
- **Updating the mod or Fabric.** Change the version in `scripts/pin-skins.ts`, run `pnpm pin:skins`, review the diff, check in game (own skin with F5, another player's skin), release. Old managed jars are removed on the next launch.

## 17. MC World wardrobe (v0.6)

The wardrobe lists the skins and capes the player made on MC World, previews them on a full-figure model and selects the worn ones. Selection changes the profile on the site, so the game (through the CustomSkinAPI of §16), the site and every launcher show the same look.

- **Site contract.** `GET /api/launcher/wardrobe/{skins|capes}?limit=20&cursor=…` → `{ hasProfile, activeId|null, items, nextCursor|null }`; skins `{ id, name, width, height, revision, createdAt, updatedAt, model: classic|slim }`, capes the same with `width: 64, height: 32, elytra`. `GET …?id=<UUID>` → raw `image/png`. `PUT` with JSON `{ id: UUID|null, previousId: UUID|null }` → `{ hasProfile, activeId }`; `null` takes the item off, `previousId` is the active item the player saw. Errors are `{ error }`: 401 `invalid_token`, 403 `insufficient_scope`, 404 `not_found`, 409 `selection_conflict`/`profile_required` (with the current `hasProfile`, `activeId`), 400, 413, 415, 503. The cursor is opaque and passed back as is. Every call carries the account's bearer token; no cookies.
- **Consent.** Since 0.18.1 the sign-in asks for `launcher:profile launcher:wardrobe` in one consent; a refreshed grant keeps its scope. A grant from an older launcher has only `launcher:profile`: the site answers 403, which the adapter maps to `ACCOUNT_REAUTH_REQUIRED`. After the usual one rotation and a second 403 the account shows «Войти снова», and that sign-in brings the full scope. There is no separate wardrobe consent.
- **Main only.** `McWorldApi` (`wardrobeList`, `wardrobeTexture`, `wardrobeSelect`) talks only to the site origin with `redirect: 'error'` and an 8 s timeout. Textures must be `image/png`, at most 512 KiB, start with a PNG signature and IHDR, and be at most 1024 px a side. `WardrobeService` (`src/core/services/WardrobeService.ts`) runs each call through `McWorldAccounts.forSelected(accountId, …)`: CANCELLED when the account is not selected before the request or by the time it answers (a late reply never reaches another account), and the usual 401 → one rotation → «Войти снова». Textures are cached in memory per selected account (120 entries, key `kind:id:revision`) and dropped on every switch, sign-out or selection of nickname-only play (`syncAccount` runs before the session change is published). Nothing about the wardrobe is written to disk.
- **Renderer.** `WardrobeScreen` mounts once per account (React `key`), so collections, textures, try-ons and messages never survive a switch; `useWardrobe` also drops replies whose `accountId` or mount generation does not match. Both kinds load at once; when the worn item is not on the first page, up to 10 pages are read to learn its model. Tiles ask for their texture on first render, at most 4 at a time. Clicking a tile tries the item on; «Надеть» sends the selections (skin first, then cape) with `previousId` = the shown active item; «Без плаща» sends `null`. Outcomes: `applied` updates the tick and clears the try-on; `conflict` updates the tick to what the site wears now and keeps the try-on; `profileRequired` shows «Сначала выбери ник на сайте»; `missing` reloads the list. Empty collections, failures with «Повторить» (every failed section), «Показать ещё», the local profile (with «Войти через MC World») and an expired session have their own states. Elytra are a property of a cape, shown as «и элитры» on its tile; there is no separate elytra choice.
- **Preview.** `SkinModel` draws the player as CSS 3D boxes whose faces use the texture as a background (`src/renderer/lib/skinModel.ts` holds the UV layout): head, body, arms (4 px Classic or 3 px Slim), legs, every second layer slightly inflated, and the cape hanging from the shoulders with its outer side (texture 1,1) facing back. 64 × 64 skins and legacy 64 × 32 skins (left limbs mirrored from the right, hat as the only second layer) and HD multiples of 64 are drawn; other sizes show «Нет предпросмотра». Drag or ←/→ turns it, «Спереди»/«Сзади» jump to the two views, −/+ zoom 0.8–1.3. Tiles show a flat front view of the skin or the outer side of the cape. No library and nothing from a CDN: the scene is ~80 DOM planes. Not drawn: animation, poses, elytra wings, and the bottom faces may be mirrored compared to the game.
- **Avatar.** After a skin change the wardrobe bumps a revision in `PlayScreen`; `useAccountHead` refetches `/api/skins/head/<nick>.png` at once without the HTTP cache (the 0.5.2 mechanism), so the picker and the wardrobe show the new head without signing out.
- **Local test.** `pnpm exec tsx scripts/wardrobe-mock.ts 8787` starts a mock of the whole contract (sign-in, `/me`, wardrobe with 23 skins incl. Slim and legacy, two capes) with test controls (`POST /__mock/config`, `/__mock/active`). In `--mode e2e` builds only, `MCWL_SITE_ORIGIN` (loopback `http` only) replaces the site for sign-in and the wardrobe, and `MCWL_E2E_OPEN_VIA=<loopback helper>` hands URLs to a helper instead of the browser (`<helper>?url=…`; the mock's `/__mock/open` follows the authorization redirect and approves at once). Release bundles contain neither (`production-bundle.test.ts`). `tests/integration/wardrobe-mock.test.ts` runs the real adapters and services against the mock over HTTP.

## 18. Settings of mods and plugins

The player edits the settings files of installed plugins and mods: `plugins/` and `config/` of an own server, `config/` of the game folder.

- **Owner of a file.** `ServerAddons.owners` and `ModCatalog.owners` give the ids and names found in the JAR metadata; `ownerOf` (`src/adapters/config/configFiles.ts`) compares them with the folder and file name. Only an unambiguous match is attributed. Everything else is listed under «Другие настройки». `ConfigOwner.files` carries a published schema (`ConfigFile`), which wins over the names.
- **Access.** The renderer sends a target (`server` + id or `game` + version) and a relative path that starts with `plugins/` or `config/`; the main process picks the directory. `..`, absolute paths and symbolic links on any part of the path are refused, so are files over 1 MiB, binary files and unknown extensions. At most 1000 files are listed.
- **Saving.** The save carries the SHA-256 of the text that was read; a different file on disk gives `CONFIG_CHANGED`, and nothing is written. A file with a syntax error gives `CONFIG_BROKEN` with the line and is written only with `force`. The write is atomic and keeps the BOM and line ends. The version before the save is kept in `<userData>/config-previous` (mode 0600) and can be swapped back. A save on a running server sets the same restart flag as a changed plugin; the launcher never restarts by itself.
- **Text.** `src/shared/configText.ts` checks YAML, JSON, JSON5, TOML, properties and HOCON and gives the line of the first mistake. `setValue` changes one value in place, so comments and order stay; it parses the result again and gives up when anything else has changed. The form shows «Это можно поменять только в «Файле»» then.
- **Privacy.** File contents, values and paths never go to the site, to the log or into diagnostics. Secret fields are shown as dots in the form and in the file.

## 19. MC World catalog of mods and plugins

A second source next to Modrinth in the game mods and in the mods and plugins of an own server. The site decides who sees it: `GET /api/launcher/features` must contain `mcworld_plugins`, and the site checks the right again on every request.

- **No answer, no section.** Not signed in, no network, an error or no feature: `plugins:list` gives `null`, and the window shows no trace of the catalog. Installed plugins do not depend on the site, they stay under «Установленные» and keep working.
- **Reading.** `src/shared/plugins.ts` holds the schemas. A broken or unknown record is skipped, the rest is used; unknown fields are ignored. Pictures are taken only from the origin of the site. Their addresses contain a key, so they are not stored, and `redact` removes `ticket=` from logs and reports.
- **Files.** Only `https://github.com/<allowed owner>/<repo>/releases/download/…`. `downloadRelease` follows redirects by hand, only to the storage of GitHub, and compares size and SHA-256 before the file gets its place. The window never sees the address of a file.
- **Installed.** An ordinary entry with the id `mcw:<slug>`. Dependencies come from Modrinth in the same operation: either everything is added or nothing. The published settings schema is kept with the entry and goes to the editor (section 18). On a running server an update waits for the restart.
- **Updates by themselves.** Before a start of the game (`ModCatalog.update`) and of an own server (`ServerAddons.update`, called from `HostedServerController.start` for the launcher, its restart and the site alike) every `mcw:` entry whose first version in the catalog is another one gets that version, so a version taken back by the site is replaced by the previous one. Modrinth entries have rules of their own (section 21), files of the player are not touched. Rules shared by both are in `src/adapters/minecraft/pluginUpdate.ts`: 4 s for the catalog, 8 s for the requirements, 10 s of silence in a download. A new version is refused when the JARs say that something would stop fitting (`mustFit`).
- **A failed update changes nothing.** The game list is written only after every file is checked. On a server the old file is copied aside first; when the files cannot be moved, all of them go back and the old list is written again. While support of mobs is being added there is no update: the plugins are a part of the way back.
- **A server that still works with an earlier version.** The replaced JAR of a two-sided mod goes to `server-mods/<sha512>.jar`. A friend's launcher updates before it compares the mods with the server, and then the version of the server wins in that game as usual. For the own server the launcher remembers what it was started with (`JoinMods.own`).
- **Older launchers** cannot read a list with `mcw:` ids.
- **Microphone (macOS).** macOS asks in the name of the launcher, because the game is its child. `NSMicrophoneUsageDescription` is set in `electron-builder.yml`. The `audio-input` entitlement matters only with the hardened runtime; today's ad-hoc signature has none.

## 20. Mods for another version of Minecraft

A file for another version must not stop the game or an own server. The launcher acts only on a sure answer: every check gives yes, no or `null`, and `null` (no metadata, a range that cannot be read) never leaves a mod out and never warns.

- **Ranges.** `src/adapters/hosting/gameVersions.ts` follows the rules of Fabric Loader, not those of npm: `26.3.x`, `~26.3-`, `>=26.4-rc.2 <26.5`, an array means "any of these". `wrongGame` also reads `breaks`. For Paper only an `api-version` newer than the server counts (`tooNew`).
- **Every start of the game.** `JoinMods.prepare` works with and without a server. It leaves out the mods that do not fit and then, step by step, the mods whose requirement went away with them. A mod whose requirement was never there is not touched. Fabric then gets another `-Dfabric.modsFolder` and the list in `-Dfabric.addMods`. Nothing in `mods/` is deleted, renamed or written. When every mod fits and no server asks for more, the start is the same as before.
- **Before the start.** `mods:skipped` runs the same decision for the selected version, so the number beside «Играть» and the start cannot disagree.
- **A JAR for an own server.** `ServerAddons.add` answers with an `AddonMismatch` instead of adding the file. A better build is offered only when Modrinth knows the SHA-512 of the file and has a build for this server. «Всё равно добавить» takes the same file: main keeps the path and the hash, the window never sends a path.
- **A crash at the start.** `BrokenMod` keeps the log of the game until it is up. `gameBlames` (`src/adapters/hosting/startFailure.ts`) reads the lines in which Fabric names a mod. Exactly one mod of the player must be named, otherwise the error stays `GAME_CRASHED`. A catalog mod is turned off as usual. A file of `mods/` is remembered by its SHA-512 for this folder and version (`modsOff` in the store) and can be turned on again in the list beside «Играть».

## 21. Newer versions from Modrinth

`src/adapters/minecraft/modrinthUpdate.ts` finds and chooses the new versions for the game and for own servers. Files of the player, JARs added with «Файл», shaders and resource packs are never updated.

- **Asking.** Two batch requests for the whole set: `POST /version_files/update` with `version_types: ["release"]` (one per rank of loaders for Paper) and `POST /version_files` for the dates of what is installed. A candidate is a release, was published later than the installed file, and its JAR does not have an earlier version. So a beta is replaced only by a later release. The game asks every 6 hours, 10 minutes after a failure (`updates.json` beside `installed.json`); an own server asks when the window with its mods is open, at most once an hour.
- **Choosing.** Everything is downloaded first, then the JARs decide: `depends`, `breaks`, `minecraft`, the version of Fabric Loader, mods inside other mods. Version ids in the dependencies of Modrinth are not a condition: Iris names one Sodium there and accepts later ones in its JAR. `choose` tries the whole set, then without each update the first trouble is about, and so on, so the largest set that works is taken. A trouble that was there before does not count. New required projects come along unless something in the set gives the same mod. What is turned off never holds back what works, stays off, and changes only when all of it could be turned on again.
- **By hand.** Installing and enabling follow the same rule: another version than the one named on Modrinth is accepted when the JARs agree, and refused when they do not (`mustAgree`, `clash`).
- **Pinned.** `pinned` in the entry. A pinned version is never a candidate, and the others are chosen around it.
- **The game.** The limits of waiting are those of section 19. Every version has a file of its own, so only `installed.json` changes, and it changes at once. A failure of any file leaves the whole earlier set.
- **The way back.** The files before the latest update stay for each version of the game and folder until the next update, at most 30 days. Until a game has started with the new set, a crash at the start gives `UPDATE_FAILED` with one button, «Вернуть прежние версии». It goes before `MOD_FAILED`: when the game still does not start after that, the next error names the mod and offers «Выключить». The versions gone back from are written to `rejected` and are not taken again by themselves; later ones are.
- **An own server** changes only by «Обновить всё». The pinned plugins for mobs are not candidates. `ServerAddons.renew` chooses, calls for the copy only when something will change, and swaps the files with the rollback of section 19. Versions that did not fit are written to `held`, and the button does not come back until there is something else. A working server is not touched: `renew` is kept with the server, the window shows «Обновится после перезапуска», and the next start does everything before the process begins. When that fails, the server starts with the earlier files and the window says why.
- **The copy.** `serverCopy.save` puts the world, its `_nether` and `_the_end`, the settings, and `plugins/` or `mods/` with `config/` into `backup (MC World)` and checks the count and size. There is one complete copy per server; the earlier one goes away only when the new one is ready, and one the player has put something into is not removed. Not enough space means no copy and no update.
- **Back from the copy.** `friends:restoreCopy` first makes a copy of what is there now, so going back can be undone too. `restoring` is written before the world is touched. No server starts while it is there; the next start or launch of the launcher finishes the work.
- **The own server and the game.** The game may have a newer version of a mod the server has. `ServerAddons.fromCatalog` gives the mods friends need with their files, and the game that joins gets them from there (`JoinModFiles.atHand`).

## 22. Mods moved to another version of Minecraft

Every version of the game has its own list. `ModCatalog.move` fills the list of one version from the list of another; `src/adapters/minecraft/modMove.ts` finds what can be moved. The list and the files of the other version are only read. Own servers are out of scope: their version does not change.

- **Where from.** The nearest earlier version that has mods this one lacks, then the nearest later one. The window lets the player take another one.
- **Finding.** One `POST /version_files/update` with `version_types: ["release"]` for all Modrinth mods, by the hashes of their old files. A second batch request tells which hashes Modrinth no longer knows; only those are asked about by project. Each MC World plugin is one request. Then the requirements are followed (`unitsOf`). A mod whose requirement has no release here counts as not released. A beta or alpha counts as no release.
- **Three answers.** `ready`, `later`, and `unknown` when the MC World catalog has not answered or nobody is signed in. `unknown` does not hold the others back. Without Modrinth there is no plan.
- **Choosing.** `tryOn` and `choose` from section 21 with everything that is already here as `fixed`, so nothing here is replaced, turned on or off. What does not fit by its JAR is reported as `clash`. What is turned off comes turned off, without new requirements and without the check against the rest: turning it on does both. `pinned` is dropped.
- **All or nothing.** Files wait as `.tmp`, and `installed.json` is written once, after all of them are checked. No network, silence, a wrong hash, no space or «Отменить» leave the earlier list. A game that starts during a move waits for it (`ModCatalog.update`).
- **Memory.** `move.json` beside the list: `hidden`, `moved`, `waiting` (whole entries, so they outlive the old list) and `tried` (versions that clashed). `ready.json` keeps the latest answer for 6 hours, or 10 minutes after a failure.
- **The offer.** The banner above Play shows only what can be moved now. While the list is empty and nothing has been moved, it is about all mods, and its X hides it for this version for good. After that it is about `waiting` only, and X drops the mods it names. Versions in `tried` are no news. Nothing is installed without the player. A mod that was moved and then removed does not come back with a later move unless the list is empty. The button in «Установленные» does not depend on the banner.
- **Shaders.** A pack is one file for all versions, so only its mark is added, when Modrinth lists this version for exactly that file and Iris is here. The choice in `iris.properties` does not change. A pack that needs another file is not moved and not shown: replacing the file would change the old version. Resource packs are not moved.
- **`mods/`** is never written. Its files take part in the check, so a mod the player already has there does not come twice.

## Сведения о входах на серверы MC World

Лаунчер задаёт отдельный временный путь `--quickPlayPath` для процесса Minecraft. Когда
Minecraft записывает успешный вход, лаунчер сверяет адрес с каталогом серверов MC World и
отправляет `POST /api/launcher/joins` с полями `serverId`, `nickname`, `version` и `os`.
Путь работает для входа из лаунчера и через меню сетевой игры Minecraft с поддержкой
Quick Play. Ошибки записи файла или API не прерывают игру. Временный файл удаляется
после выхода из Minecraft при работающем лаунчере. Отчёт не включает токен, учётную
запись, IP или журналы игры.
