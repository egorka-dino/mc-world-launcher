# S01 feasibility spike: result

**Gate: PASSED** on 2026-12-04. Minecraft 1.21.1 was installed with the XMCL 6.x installer, Mojang's Java 21 runtime was installed beside it, and the real game started on this Mac with an offline session (`Setting user: SpikeDev`, `Sound engine started`), then exited cleanly on SIGTERM.

Script: `scripts/spike.ts` (`pnpm spike -- <flags>`). Machine: MacBook Pro, Apple M1 Pro, 32 GB, macOS 27.2.1, Node v24.4.1 (project target is Node 22, see S00), arm64.

```
pnpm spike -- [--root=<dir>] [--version=1.21.1] [--nickname=SpikeDev] [--memory=2048]
              [--cancel-after=<s>] [--no-launch] [--java=<path>] [--timeout=180] [--hold=2]
```

Files go to the app data layout of ARCHITECTURE §7, default root `~/Library/Application Support/MC World Launcher` (`game/`, `runtimes/`), never into the repo. The spike session is always offline: the UUID is UUID v3 of `OfflinePlayer:<name>`, the access token is a placeholder and is printed as `<redacted len=N>`.

## Exact package versions

| Package | Version | Note |
| --- | --- | --- |
| `@xmcl/installer` | **6.3.7** | 6.4.0 (npm `latest`) cannot be installed, see Problems 1 |
| `@xmcl/core` | 2.16.3 | |
| `@xmcl/unzip` | 2.2.0 **patched** | transitive; broken `main`, see Problems 2 (`patches/@xmcl__unzip@2.2.0.patch`) |
| `@xmcl/file-transfer` | 2.1.4 | transitive |
| `@xmcl/yauzl` | 2.10.0 | transitive |
| `electron` / `electron-vite` / `vite` | 45.6.1 / 6.0.0 / 8.4.1 | S00 |
| `typescript` | 6.0.3 | typescript-eslint 8.74 supports `<6.1`; TS 7 not usable yet |
| `@xmcl/user` | not used | offline UUID is 10 lines (`offlineUuid`), no dependency needed |

All versions are exact in `package.json` and locked in `pnpm-lock.yaml`.

## Calls that worked (and where they differ from ARCHITECTURE §6.3)

```ts
import { MinecraftFolder, Version, launch, createMinecraftProcessWatcher } from '@xmcl/core'
import { ProgressTrackerMultiple, createDefaultNodeInstallRuntime, executeInstallManifest, executeInstallWorkflow,
         createJavaRuntimeInstallWorkflow, fetchJavaRuntimeManifest, getVersionList, diagnoseInstallation,
         resolveMinecraftVersionJsonInstallFile, resolveAssetMetadataInstallManifest, resolveMinecraftJarInstallFile,
         resolveLibraryInstallFiles, resolveAssetObjectInstallFiles } from '@xmcl/installer'

// 1. manifest: v2 URL explicitly, otherwise there is no sha1 (see Problems 3)
const list = await getVersionList({ remote: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json' })
const entry = list.versions.find(v => v.id === '1.21.1')           // { id, type, time, releaseTime, url, sha1, complianceLevel }

// 2. one runtime per stage, with a progress tracker (NOT createNodeInstallRuntime + onEvent, see Problems 5)
const runtime = () => createDefaultNodeInstallRuntime({ signal, tracker: new ProgressTrackerMultiple() })
await executeInstallManifest({ schemaVersion: 1, tasks: [{ id: 'version-json', type: 'files',
  files: [resolveMinecraftVersionJsonInstallFile(entry, folder)] }] }, runtime(), { signal, attempts: 3, onEvent })
let resolved = await Version.parse(folder, '1.21.1')
await executeInstallManifest(resolveAssetMetadataInstallManifest(resolved, folder, { useHashForAssetsIndex: true }), runtime(), …)  // Problems 4
resolved = await Version.parse(folder, '1.21.1')
const files = [resolveMinecraftJarInstallFile(resolved)!, ...resolveLibraryInstallFiles(resolved.libraries, folder),
               ...await resolveAssetObjectInstallFiles(resolved, folder, { useHashForAssetsIndex: true })]
await executeInstallManifest({ schemaVersion: 1, tasks: [{ id: 'game-files', type: 'files', files }] }, runtime(), { signal, attempts: 3, onEvent })

// 3. Java: target is looked up in Mojang's all.json by platform key + component
const target = all['mac-os-arm64']['java-runtime-delta'][0]        // { manifest: { url, sha1, size }, version: { name } }
await executeInstallWorkflow(createJavaRuntimeInstallWorkflow({ target, destination: runtimesDir + '/java-runtime-delta' }), runtime(), { signal, onEvent })

// 4. diagnose → undefined means complete and valid
await diagnoseInstallation(await Version.parse(folder, '1.21.1'))

// 5. launch
const proc = await launch({ gamePath, resourcePath: gamePath, version: '1.21.1', javaPath, minMemory: 1024, maxMemory: 2048,
  gameProfile: { name, id: offlineUuid(name) }, accessToken: '<placeholder>', userType: 'legacy',
  launcherName: 'mc-world-launcher', launcherBrand: 'MC World', extraExecOption: { detached: false } })
```

`fetchJavaRuntimeManifest({ target })` returns the file list of a runtime (431 entries for delta) and picks the platform key itself (`osx`+`arm64` → `mac-os-arm64`); the install workflow wants the *target* object from `all.json`, which the spike fetches directly from `https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json` (`DEFAULT_RUNTIME_ALL_URL`).

## Results

### Fresh install and launch

| Item | Result |
| --- | --- |
| Version | 1.21.1, url `https://piston-meta.mojang.com/v1/packages/c2edce3f2e7ea75b0bb0cdf778c6876aa00f2b14/1.21.1.json`, sha1 `c2edce3f2e7ea75b0bb0cdf778c6876aa00f2b14` |
| Files ensured | client jar 1, libraries 63, asset objects 3913 (+ Java runtime 431 entries) |
| Download | 977.4 MB through the tracker (`1 024 904 763 B`); on disk `game/` 948 MB, `runtimes/` 105 MB |
| Duration | **52.0 s** total (game 44.9 s, Java 6.0 s) on a fast connection |
| `diagnoseInstallation` | `undefined` (clean) |
| Java | `runtimes/java-runtime-delta/jre.bundle/Contents/Home/bin/java`, `java.version=21.0.13.1`, `os.arch=aarch64`, vendor Microsoft |
| Launch | `-XstartOnFirstThread -Xdock:name=Minecraft -Xms1024M -Xmx2048M … --username SpikeDev --uuid a6954007-e1dd-38a3-b95f-53761ae46dca --userType legacy` |
| Success marker | `Sound engine started` after **8.4 s** (5.4 s on later runs) |
| Exit | SIGTERM → exit code **143**, no java process left |

Evidence from the game's own log (stdout):

```
Setting user: SpikeDev
Backend library: LWJGL version 3.3.3+5
OpenAL initialized on device MacBook Pro Speakers
Sound engine started
```

While the game ran (`--hold=25`), `CGWindowListCopyWindowInfo` listed an on-screen window owned by `java` (770 × 458 at 479,200) and `ps` showed the java process at about 1 GB RSS. `game/logs/latest.log` contains normal render-thread lines (`Created: 1024x512x0 minecraft:textures/atlas/gui.png-atlas`) and one harmless shader `WARN`.

### Second run (nothing to download)

`install finished in 1.2 s; tracker bytes = 38 472 B; disk growth = 0 B`. The `game-files` task took 105 ms (3980 files validated, none downloaded). The 38 KB are the small metadata documents (runtime manifest etc.). The game started again (`Sound engine started` after 5.4 s).

### Cancel and resume

Fresh root, `--cancel-after=10`: at 10.0 s `162.0 MB` were downloaded; `AbortController.abort()` made `executeInstallManifest` reject with `AbortError` ("The operation was aborted", `name === 'AbortError'`) within about 0.5 s (a `file-retry` event with an `AggregateError` fires just before). Disk held 172 MB. The next run without the flag completed in 39.0 s, downloaded **820.5 MB** (162.0 + 820.5 ≈ 982 MB, the full set plus about 5 MB of in-flight files that were refetched), and `diagnoseInstallation` was clean. Only missing files were downloaded.

### Not run

Windows and Intel Mac (`mac-os`) runtimes. The Microsoft path does not exist (offline-only decision), so there is no MSA run.

## Answers to the plan's questions

- **`userType` for an offline session:** `'legacy'` works and is the typed value (`'mojang' | 'legacy'`). XMCL defaults to `msa` at runtime when it is omitted. Nothing in 1.21.1 single player depends on it.
- **Java path in the runtime folder:** `<runtimesDir>/<component>/jre.bundle/Contents/Home/bin/java` (macOS). `java.version` has four parts (`21.0.13.1`), so parse the major as the leading integer.
- **Download size:** about **1 GB**, not 600 MB (assets alone are 829 MB). Free space needed is about 1.2 GB.
- **Is `diagnoseInstallation` enough for status?** Yes, once the asset index is installed in the layout it expects (Problems 4).

## Problems found

1. **`@xmcl/installer@6.4.0` cannot be installed.** It depends on `@xmcl/unzip@^2.2.1`, which does not exist on npm (latest is 2.2.0). `pnpm add` fails with `ERR_PNPM_NO_MATCHING_VERSION`. 6.3.7 depends on `^2.2.0` and installs. Pinned to 6.3.7; bump to 6.4.x only after upstream republishes.
2. **`@xmcl/unzip@2.2.0` was published with `"main": "./index.ts"`** (the `publishConfig` override is not applied by npm) and a `workspace:^*` dependency. `import '@xmcl/core'` crashes with `Cannot find module …/@xmcl/unzip/index.ts` under tsx, and would under Electron. Fixed with a committed pnpm patch that points `main`/`module`/`types` to `dist/`. The patch is in `patches/` and registered in `package.json` → `pnpm.patchedDependencies`. Re-check when upgrading.
3. **`getVersionList()` defaults to the v1 manifest** (`launchermeta.mojang.com/mc/game/version_manifest.json`), which has no `sha1`. Pass `remote: …/version_manifest_v2.json`; the entries then carry `sha1` and `complianceLevel` (the TypeScript type does not declare them, the values are there). A§6.2 already said v2; the call needed the explicit `remote`.
4. **Asset index layout.** `diagnoseInstallation` looks for the index at `assets/indexes/<sha1>.json` (it calls `diagnoseVersionAssets` with `useHashForAssetsIndex: true`). The resolvers default to `<assetsId>.json`, so a naive install is immediately reported as broken (`{ assetsIndex: … }`). Pass `{ useHashForAssetsIndex: true }` to `resolveAssetMetadataInstallManifest` and `resolveAssetObjectInstallFiles`; XMCL then also links `17.json` → `<sha1>.json`, which the game reads.
5. **Progress.** `onEvent` only reports task start/end, retries and Java strategies. Byte progress comes from a `ProgressTrackerMultiple` passed as `tracker` to **`createDefaultNodeInstallRuntime`** (not `createNodeInstallRuntime`). `tracker.progress` / `tracker.total` give bytes (the total is known up front from the metadata sizes); there is no per-file done counter, but `tracker.trackers` holds one entry per file XMCL actually downloads and `done` flips when it finishes (measured: fresh install = 4100 trackers, all done; second run = 1, a metadata document; skipped files create none). S06 derives `doneFiles` from finished trackers and `totalFiles` from `files.length`; note that after a resume `doneFiles` counts only files downloaded in this pass, so S06 should add the number of files skipped as valid (`files.length` minus pending). Use one runtime and one tracker per stage.
6. **The game writes its log to stdout as log4j XML events** (`<log4j:Event …><log4j:Message><![CDATA[…]]></log4j:Message></log4j:Event>`, from the version's `log_configs/client-1.12.xml`), several lines per event, with stack traces inside CDATA. The plain-text log is `game/logs/latest.log`. S08/S09 must either assemble and parse these events (preferred: show `[LEVEL] logger: message`) or tail `latest.log`; splitting by newline alone shows raw XML in the log drawer. The `Sound engine started` marker survives inside the message text.
7. `pnpm spike` once hung after a failed install because a progress timer kept the event loop alive; fixed (timer is cleared in `finally`).
8. S01's `--cancel-after` aborts with a `DOMException` named `AbortError`; `toPublicError` maps that name to `CANCELLED`.

## Changes this spike forces on the docs

Applied in the same commit: A§6.3 snippet (real calls), A§6.2 note (`remote`), A§12 download size, D§6.3 `DISK_FULL` copy ("около 1,5 ГБ"), PLAN S06 (`doneFiles` from trackers, `useHashForAssetsIndex`, 6.3.7 pin), PLAN S08/S09 (XML log events).
