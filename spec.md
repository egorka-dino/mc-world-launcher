# MC World Launcher — MVP v0.1

## 1. Objective

Build a minimal, cross-platform desktop launcher for Minecraft Java Edition under the MC World brand.

The primary goal is to validate the complete installation and game launch lifecycle using existing launcher libraries.

The MVP must be independent of the existing MC World backend.

## 2. Technology stack

- Electron
- React
- TypeScript with strict mode
- Vite / electron-vite
- Tailwind CSS
- shadcn/ui
- Lucide icons
- @xmcl/core
- @xmcl/installer
- electron-store
- Zod
- Vitest
- electron-builder
- pnpm
- GitHub Actions

Verify dependency compatibility during the initial feasibility spike. Pin working versions using a lockfile.

## 3. Target platforms

Primary development and validation platform:

- macOS, including Apple Silicon where applicable.

Secondary platform:

- Windows x64.

Linux compatibility should not be intentionally broken, but Linux testing is not required for MVP acceptance.

## 4. Functional requirements

### FR-01 — Local player profile

- Maintain one local player profile.
- Allow the user to enter and edit a Minecraft-compatible username.
- Persist the profile between application restarts.
- Separate profile identity from authentication and game entitlement.
- Do not require MC World or Microsoft sign-in for opening and configuring the launcher.
- Use properly licensed Minecraft installations for real game-launch validation.
- Do not implement game entitlement bypasses.

### FR-02 — Minecraft version selection

- Fetch the official Minecraft version manifest.
- Display stable Minecraft releases.
- Exclude snapshots by default.
- Display installation status for supported versions.
- Persist the selected version.
- Cache version metadata locally.
- Initially validate Minecraft 1.21.1.
- Only advertise additional versions as supported after validation.

### FR-03 — Game installation

- Install supported Minecraft versions using XMCL libraries.
- Download required libraries, assets and native dependencies from official sources.
- Verify file integrity where checksums are available.
- Skip valid files that are already installed.
- Report installation progress.
- Support cancellation and retry.
- Do not bundle or redistribute Minecraft game binaries.

### FR-04 — Java runtime management

- Resolve the Java version required by the selected Minecraft release.
- Detect compatible installed Java runtimes.
- Download a compatible runtime from a trusted source when necessary.
- Validate runtime architecture and version.
- Allow an advanced user to select a custom Java executable.
- Report actionable errors when Java cannot be initialized.

### FR-05 — Game launch

- Use XMCL Core for the game launch lifecycle.
- Validate installation and runtime prerequisites.
- Respect configured memory allocation.
- Start Minecraft as a separate process.
- Prevent accidental duplicate launches.
- Monitor process lifecycle and exit status.
- Capture stdout and stderr.
- Support game termination.
- Use supported, authorized launch sessions.

### FR-06 — Application settings

Persist:

- Selected game version.
- Local player profile.
- Memory allocation.
- Java runtime preference.
- Game data directory.
- Application window preferences.

Validate settings before use.

### FR-07 — Diagnostics

- Provide access to launcher and game logs.
- Display human-readable installation and launch errors.
- Allow users to copy diagnostic information.
- Never expose authentication tokens or other secrets in logs.

## 5. UI requirements

Visual references:

- Modrinth App: component style and dark theme.
- Official Minecraft Launcher: hero area and primary play action.
- Lunar Client: gaming brand presentation.

Default window:

- 1000 × 650 pixels.
- Minimum size: 800 × 550 pixels.
- Resizable.
- Native window controls.

Design:

- Dark background.
- Green primary accent.
- Existing MC World branding.
- Consistent spacing and typography.
- Limited decorative effects.
- No unnecessary navigation or placeholder features.

### Play screen

- MC World logo.
- Minecraft landscape hero.
- Player profile field.
- Minecraft version selector.
- Installation status.
- Primary action: Install and Play / Play.
- Installation progress and cancellation.
- Running game status.
- Access to logs.
- Settings navigation.

### Settings screen

- Memory allocation slider.
- Java runtime selection.
- Game directory.
- Open game directory action.
- Open logs directory action.
- Launcher version.

Memory allocation must respect available system memory.

## 6. Application architecture

Separate the following layers:

1. Renderer — React UI.
2. Preload — typed and restricted IPC bridge.
3. Application services — use cases and lifecycle coordination.
4. Infrastructure adapters — XMCL, filesystem, Java, downloads and process execution.

The renderer must not directly access Node.js, the filesystem or process execution.

Enable context isolation. Disable Node integration in the renderer. Validate IPC inputs in the main process.

Define service interfaces before parallel implementation begins.

Required services:

- ProfileService
- VersionService
- JavaService
- InstallationService
- LaunchService
- SettingsService
- DiagnosticsService

Keep launcher services independent of Electron wherever practical.

## 7. Game lifecycle

The UI must reflect an explicit lifecycle state machine:

- idle
- checking
- installing
- launching
- running
- stopping
- error

Cancellation and retry must return the application to a consistent state.

Do not infer installation success from the existence of a single file.

## 8. Data isolation

- Use a dedicated MC World Launcher data directory.
- Never modify existing official launcher or TLauncher installations.
- Preserve worlds, screenshots and user data.
- Do not delete user data during repair or reinstallation.
- Keep launcher configuration separate from game files.

## 9. Extensibility

Prepare clean extension points for future features:

- MC World account authentication.
- Fabric / Forge / NeoForge.
- Multiple game instances.
- CustomSkinLoader integration.
- MC World cosmetics API.
- Modpack manifests.
- Server catalog.
- Launcher updates.
- CLI / MCP / AI-driven application operations.

Do not implement these features in v0.1.

Avoid speculative abstractions that are not required by the current MVP.

## 10. Testing requirements

Unit tests:

- Configuration validation.
- Version manifest parsing.
- Runtime selection.
- Installation state transitions.
- Launch state transitions.
- IPC input validation.
- Error mapping.

Integration tests:

- Version manifest retrieval.
- Installation workflow with test adapters.
- Java process detection.
- Process lifecycle monitoring.
- Settings persistence.

Manual acceptance tests:

- Fresh installation on macOS.
- Successful launch using a valid game installation and authorized session.
- Second launch without redundant downloads.
- Cancellation and retry after interrupted installation.
- Settings persistence after restart.
- Clear error messages for invalid Java configuration.
- Windows installation and launch smoke test.

Do not substitute mocked UI success for actual game execution.

## 11. Definition of done

The MVP is complete when:

- The desktop application builds successfully.
- The user can select a supported Minecraft version.
- Required files and Java dependencies can be installed.
- An authorized Minecraft installation launches successfully.
- Installation progress and errors are visible.
- A second launch reuses installed files.
- User settings survive application restarts.
- Existing Minecraft installations are not modified.
- Automated checks pass.
- macOS and Windows build artifacts are produced.
- README contains setup, development, build and troubleshooting instructions.
- Known limitations are documented.

## 12. Out of scope

- Production MC World authentication.
- Microsoft account acquisition or entitlement bypass.
- Custom authentication servers.
- Mod loaders and mod catalogs.
- Custom skins and capes.
- Multiplayer authentication.
- Multiple instances.
- Automatic launcher updates.
- Telemetry.
- Store and social features.
- Mobile platforms.

## 13. Implementation process

Start with a feasibility spike for XMCL installation, Java runtime resolution and actual authorized game execution.

Do not build the complete UI before validating the core lifecycle.

Once the spike passes, establish shared service interfaces and allow parallel implementation through separate Git branches or worktrees.

All tasks must include acceptance criteria, tests, documentation and known limitations.

An integration agent must verify the combined application and resolve cross-module issues before release.