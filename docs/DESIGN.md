# MC World Launcher: design (v0.1)

Status: design, 2026-12-04. Target OS: macOS (Ivan's decision). Read with [ARCHITECTURE.md](ARCHITECTURE.md) (states, error codes, IPC) and [PLAN.md](PLAN.md). An HTML mockup with the exact tokens is in [mockups/play.html](mockups/play.html); open it in a browser.

## 1. Audience, task, tone

- **Who:** kids (roughly 8–14) who already use the MC World site and TLauncher, sometimes with a parent nearby.
- **Task:** choose a version, press one button, play. Everything else (memory, Java, folders, logs) is secondary and lives in Settings or behind the log button.
- **Tone:** MC World's voice: short, friendly, informal "ты", no jargon on the main path. Examples from the site: "Твори чудеса в Minecraft!", "Лаунчер Minecraft ещё в разработке." Technical words (Java, ГБ, журнал) appear only in Settings, logs and error details.
- **Language:** Russian UI (Question 2 in ARCHITECTURE.md §11). English column in §6 is a reference for a future locale, not shipped.

Principles applied from the Trash Lab Design Playbook:

1. Functional minimalism: one screen with one primary action. No placeholder navigation, news, store or social areas (also spec §5).
2. Status, control, recovery: the play bar always shows the current lifecycle state; every busy state has Cancel or Stop; every error names the next action and keeps the user's input.
3. Progressive disclosure: memory, Java, folders and unverified versions are in Settings; raw logs are in a drawer; error details are behind "Подробнее".
4. Accessibility: WCAG 2.2 AA (contrast table in §3.4), 44 px targets (MC World standard; above the 24 px minimum), visible focus, status announcements, keyboard-complete flows.

## 2. MC World visual language (what we reuse)

Taken from MC World `origin/main` (`style.css` `:root`, `app/components/ui/ui.css`, `app/styles/site.css`) and the live home page, checked 2026-12-04:

- Dark graphite background with two faint radial glows (green top-left, orange bottom-right).
- Panels: `--panel` fill, 1 px `--border`, radius 8 px. Controls: radius 4 px, min height 44 px.
- Primary button: green fill `#6ab04c`, near-black text `#12150f`, Jost 600, a 3 px darker-green bottom "block" shadow `0 3px 0 #3f7a2a`; presses down 1 px on `:active`.
- Display font **Press Start 2P** only for the brand and the page H1, weight 400, scaled 0.55 (H1 22 px). Everything else **Jost**. Code/logs **JetBrains Mono** 500.
- Focus ring: 2 px `--accent-3` (`#8ab4f8`), offset 2 px.
- Status dot: 10 × 10 px square, radius 2 px, in the tone color, followed by text (`.ui-status`).
- Progress: 8 px bar, track `--panel-3`, fill `--accent`, radius 4 px (`.ui-progress`).
- Icons: Lucide, 16–20 px, `aria-hidden` when next to a text label.
- The MC-Launcher button on the site draws a pixel landscape (grass top, dirt bottom) with CSS gradients and a pink glow. The launcher hero reuses that grass/dirt palette so the button and the app feel like one product. The pink glow is the button's identity on the site; the app does not repeat it (spec: "limited decorative effects").

## 3. Design tokens

### 3.1 Colors (exact MC World values)

| Token (Tailwind name) | Value | MC World source | Use |
| --- | --- | --- | --- |
| `bg` | `#1a1d22` | `--bg` | window background |
| `panel` | `#2a2e35` | `--panel` | play bar, dialogs, drawer |
| `panel-2` | `#343941` | `--panel-2` | default buttons, popovers, hover rows |
| `panel-3` | `#3d424a` | `--panel-3` | button hover, progress track |
| `border` | `#4a4f58` | `--border` | 1 px borders and dividers |
| `text` | `#e8e6df` | `--text` | body text |
| `text-soft` | `#b9bdc2` | `--ui-text-soft` | secondary text, descriptions |
| `muted` | `#9aa0a6` | `--muted` | hints, meta (not on `panel-2`, see §3.4) |
| `accent` | `#6ab04c` | `--accent` | primary button, installed status, progress fill, brand |
| `accent-hover` | `#77bd58` | `ui.css` | primary hover |
| `accent-shadow` | `#3f7a2a` | `--ui-accent-shadow` | primary 3 px bottom shadow |
| `on-accent` | `#12150f` | `--ui-on-accent` | text on green |
| `accent-2` | `#ffb347` | `--accent-2` | warnings: partial install, offline, unverified version |
| `accent-3` | `#8ab4f8` | `--accent-3` | focus ring, info, links in dialogs |
| `danger` | `#ee5555` | `--danger` (`#e55`) | error border, Stop button border |
| `danger-text` | `#ff8a8a` | `--ui-danger-text` | error text |
| `code-bg` | `#0e1013` | `--code-bg` | inputs, log view, device code box |
| `code-text` | `#a7e85f` | `--code-text` | device code digits |
| `link` / `link-hover` | `#c1dcf7` / `#eef6ff` | `--link` | text links |

Hero-only palette (from the site's MC-Launcher button, original art, no Mojang textures): grass `#a1d35d`, `#86b84c`, `#6ba641`, `#548436`, `#4b7935`, `#38682f`; dirt `#744832`, `#a77048`, `#92613f`, `#57372b`, `#4b2e23`; sky gradient `#2b3a55` → `#1a1d22` (dark sky so the H1 and logo stay legible and the app keeps a dark background).

### 3.2 Typography

| Role | Font | Size / line-height | Weight | Notes |
| --- | --- | --- | --- | --- |
| Brand in top bar | Press Start 2P | 14 / 1 | 400 | color `accent` |
| H1 on hero | Press Start 2P | 22 / 1.35 | 400 | `calc(40px * .55)`; color `text`, accent span in `accent` |
| Section heading (Settings) | Jost | 18 / 1.3 | 600 | |
| Dialog title | Jost | 20 / 1.3 | 600 | |
| Body, inputs | Jost | 16 / 1.4 | 400–500 | |
| Primary button | Jost | 20 / 1 | 600 | |
| Labels | Jost | 14 / 1.3 | 500 | |
| Hints, meta, errors under fields | Jost | 13 / 1.4 | 400 | |
| Logs, paths | JetBrains Mono | 13 / 1.5 | 500 | |
| Device code | JetBrains Mono | 28 / 1.2 | 500 | letter-spacing .08em, color `code-text` |

Fonts are bundled via `@fontsource/jost` (400, 500, 600, 700; latin + cyrillic), `@fontsource/press-start-2p` (400; latin + cyrillic), `@fontsource/jetbrains-mono` (500). No Google Fonts requests at runtime.

### 3.3 Spacing, radius, elevation, motion

- Spacing scale (px): 4, 8, 12, 16, 20, 24, 32. Window side gutter 24 px (16 px when width < 900).
- Radius: 4 px controls (`--radius-sm`), 8 px panels/dialogs (`--radius-lg`), 999 px only for chips (not used in v0.1).
- Heights: controls 44 px; primary play button 56 px; top bar 56 px; play bar 120 px.
- Elevation: dialogs and drawer `0 24px 64px rgba(0,0,0,.5)`; popovers `0 12px 32px rgba(0,0,0,.45)`. No other shadows except the primary button's block shadow.
- Motion: 120 ms color/border transitions; dialog pop 140 ms; indeterminate progress stripes 1.2 s. All animation is disabled under `prefers-reduced-motion: reduce`.

### 3.4 Contrast (computed, WCAG 2.x formula)

| Pair | Ratio | Result |
| --- | --- | --- |
| `text` on `bg` | 13.5 | AA |
| `text-soft` on `panel` | 7.2 | AA |
| `muted` on `bg` / `panel` | 6.4 / 5.2 | AA |
| `muted` on `panel-2` | 4.4 | **fails** for normal text: use `text-soft` on `panel-2` |
| `on-accent` on `accent` (primary button) | 7.0 | AA |
| `accent` text on `bg` / `panel` | 6.4 / 5.2 | AA |
| `danger-text` on `panel` | 6.0 | AA |
| `accent-2` on `panel` | 7.7 | AA |
| `accent-3` focus ring on `bg` | 8.0 | ≥ 3:1 non-text |
| `border` on `bg` | 2.05 | below 3:1. Accepted as MC World's decorative border. Inputs are identified by their `code-bg` fill + persistent label, never by the border alone. |
| `code-text` on `code-bg` | 13.0 | AA |

### 3.5 Implementation of tokens (`src/renderer/styles/tokens.css`)

Tailwind v4 theme plus shadcn variables mapped to the same values, so shadcn components inherit MC World colors without per-component overrides.

```css
@import "tailwindcss";
@import "@fontsource/jost/400.css"; @import "@fontsource/jost/500.css"; @import "@fontsource/jost/600.css"; @import "@fontsource/jost/700.css";
@import "@fontsource/press-start-2p/400.css";
@import "@fontsource/jetbrains-mono/500.css";

@theme {
  --color-bg: #1a1d22;  --color-panel: #2a2e35;  --color-panel-2: #343941;  --color-panel-3: #3d424a;
  --color-border: #4a4f58;  --color-text: #e8e6df;  --color-text-soft: #b9bdc2;  --color-muted: #9aa0a6;
  --color-accent: #6ab04c;  --color-accent-hover: #77bd58;  --color-accent-shadow: #3f7a2a;  --color-on-accent: #12150f;
  --color-accent-2: #ffb347;  --color-accent-3: #8ab4f8;  --color-danger: #ee5555;  --color-danger-text: #ff8a8a;
  --color-code-bg: #0e1013;  --color-code-text: #a7e85f;  --color-link: #c1dcf7;  --color-link-hover: #eef6ff;
  --font-sans: "Jost", system-ui, sans-serif;
  --font-display: "Press Start 2P", monospace;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;
  --radius-sm: 4px;  --radius-lg: 8px;
}

:root {               /* shadcn/ui variable contract */
  --background: #1a1d22;  --foreground: #e8e6df;
  --card: #2a2e35;  --card-foreground: #e8e6df;
  --popover: #343941;  --popover-foreground: #e8e6df;
  --primary: #6ab04c;  --primary-foreground: #12150f;
  --secondary: #343941;  --secondary-foreground: #e8e6df;
  --muted: #343941;  --muted-foreground: #b9bdc2;
  --accent: #3d424a;  --accent-foreground: #e8e6df;      /* shadcn "accent" = hover surface, not MC green */
  --destructive: #ee5555;  --destructive-foreground: #ff8a8a;
  --border: #4a4f58;  --input: #4a4f58;  --ring: #8ab4f8;
  --radius: 4px;
  color-scheme: dark;
}

body {
  margin: 0; background: var(--color-bg); color: var(--color-text); font: 400 16px/1.4 var(--font-sans);
  background-image:
    radial-gradient(circle at 20% 0%, rgba(106,176,76,.08) 0%, transparent 40%),
    radial-gradient(circle at 80% 100%, rgba(255,179,71,.06) 0%, transparent 40%);
  -webkit-font-smoothing: antialiased; user-select: none;            /* app chrome; inputs/logs re-enable selection */
}
:focus-visible { outline: 2px solid var(--color-accent-3); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
```

The app is dark only (spec §5 "dark background"); there is no light theme.

### 3.6 Components (shadcn/ui restyled to MC World)

Install with `pnpm dlx shadcn@latest add button input label select slider radio-group switch dialog sheet tooltip sonner tabs scroll-area`. Then restyle as below; do not add other components without a need on a screen.

| Component | MC World look | Variants used |
| --- | --- | --- |
| `Button` | `.ui-button`: 44 px, radius 4, 1 px `border`, `panel-2` fill, Jost 500 16 | `default`; `primary` (green, `0 3px 0 accent-shadow`, Jost 600; size `play` = 56 px tall, 20 px text, min-width 220 px); `ghost` (transparent, `link` color); `danger` (transparent, `danger` border, `danger-text`) |
| `IconButton` (Button size `icon`) | 44 × 44, same variants, **required** `label` → `aria-label` + Tooltip | `default`, `quiet` |
| `Input` | `.ui-input`: 44 px, `code-bg` fill, 1 px `border`, focus border `accent-3`, invalid border `danger` | text; readonly path variant uses mono 13 px |
| `Select` | `.ui-select-trigger`: like Input with chevron; items 40 px with right-aligned meta text 13 px `muted`; check icon `accent` | — |
| `Slider` | track 8 px `panel-3`, range `accent`, thumb 20 px `text` with 2 px `accent` ring | — |
| `RadioGroup`, `Switch` | `accent` when checked | — |
| `Dialog` | `.ui-modal`: `panel`, radius 8, title 20/600, footer with top border; Esc and overlay click close (except during sign-in request) | — |
| `Sheet` | right drawer 560 px (full width < 900 px), `panel` | — |
| `Tooltip` | `panel-2`, 13 px, shows shortcut on the right in `muted` | — |
| `Sonner` toast | bottom-center, `panel-2`, 4 s, for confirmations only ("Скопировано", "Сохранено") | — |
| `Progress` (custom, native `<progress>`) | `.ui-progress` | determinate, indeterminate |
| `Status` (custom) | `.ui-status` square dot + text in tone | `ok` (accent), `warn` (accent-2), `error` (danger-text), `idle` (muted), `busy` (accent-3) |

## 4. Layout

Window 1000 × 650 default, min 800 × 550, resizable (spec §5). Native window controls. On macOS the top bar starts after an 80 px inset for the traffic lights and the whole bar is a drag region (`-webkit-app-region: drag`; buttons `no-drag`). v0.1 targets macOS only (Ivan, 2026-12-04); a later Windows build would keep its native title bar above this top bar.

```
1000 px
┌──────────────────────────────────────────────────────────────────────────────┐
│ ● ● ●  [▣] MC WORLD                                         [≡ журнал] [⚙]   │ top bar 56
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│   ИГРАЙ В                                                                    │ H1 22px, top-left over
│   MINECRAFT!                                                                 │ the dark sky, 24px left,
│   Java Edition                                                               │ 28px top
│                          HERO  (pixel landscape, fills)                      │
│                                                                              │
├──────────────────────────────────────────────────────────────────────────────┤
│ [error / offline banner, only when present]                                  │ 0 or 56–72
├──────────────────────────────────────────────────────────────────────────────┤
│ Имя игрока             │ Версия                        │                     │
│ [Steve_____________]   │ [1.21.1                    ▾] │  [▶  ИГРАТЬ      ]  │ play bar 120
│ ✓ Microsoft: Steve     │ ■ Установлена                 │                     │
└──────────────────────────────────────────────────────────────────────────────┘
   grid: 280px | 1fr | 236px, gap 24, padding 20/24
```

- The title sits over the dark sky, never over the grass: green `accent` text on green grass fails contrast.
- Hero height = window height − 56 − 120 − banner. At 550 px min height the hero is ≥ 270 px (≥ 200 px with a banner). The H1 hides when hero < 180 px.
- Play bar columns at the 800 px minimum: 260 | 1fr (≥ 236) | 220, gap 16, side padding 16.
- Settings uses the same top bar (with a back button) and a single centered column, max-width 640 px, scrollable.
- Nothing scrolls horizontally at any supported size.

## 5. Screens and states

### 5.1 Play screen: state matrix

The play bar renders only from `GameState` (ARCHITECTURE.md §5.1), `SessionSummary`, and the selected `VersionItem`.

| State | Middle column (version) | Right column (action) | Notes / live region |
| --- | --- | --- | --- |
| Boot (no state yet, < 300 ms typical) | `panel-2` skeleton blocks 44 px | disabled primary "Играть" | no spinner; hero renders immediately |
| `checking` | select disabled; status `busy` "Проверяем файлы…" | primary disabled, label unchanged, small spinner icon | `aria-busy` on the bar |
| `idle`, `missing` | select; status `idle` "Не установлена" | primary **"Установить и играть"** (icon Download) | |
| `idle`, `partial` | status `warn` "Установлена не полностью" | primary **"Доустановить и играть"** | |
| `idle`, `installed` | status `ok` "Установлена" | primary **"Играть"** (icon Play) | |
| `installing` | replaced by progress block (below) | default button **"Отменить"** (icon X) | polite announcement at 0/25/50/75/100 % |
| `launching` | status `busy` "Запускаем игру…" + indeterminate progress | primary disabled "Запускаем…" | |
| `running` | status `ok` "Игра запущена" + "идёт 12 мин" | danger button **"Остановить игру"** (icon Square) | |
| `stopping` | status `busy` "Останавливаем…" | danger disabled | |
| `error` | last known status | primary label from `retry`: "Повторить" (retry install/check) or "Играть" | banner above play bar (§5.3), `role="alert"` |
| No session, any idle | unchanged | primary still enabled; press → sign-in dialog opens, then flow continues | account line shows "Войти через Microsoft" |

Progress block (installing), replaces the version column:

```
Скачиваем игру · библиотеки                          47 %
[██████████████████░░░░░░░░░░░░░░░░░░░░]
312 из 604 МБ · 1 840 из 3 912 файлов
```

- First line: step + phase (`Скачиваем Java`, `Скачиваем игру · версия / библиотеки / звуки и текстуры`), percent right-aligned (tabular numbers).
- Byte line uses МБ with one decimal under 10 МБ; if totals are unknown, show only "1 840 файлов" and an indeterminate bar.
- While installing, the version select and username field are disabled (changing them mid-install is not allowed).

Account column:

| Session | Line under the username field |
| --- | --- |
| signed in | `✓ Microsoft: Steve` (`text-soft`; icon `accent`) + quiet icon button "Выйти" in Settings, not here |
| signed out | ghost button **"Войти через Microsoft"** (icon LogIn) |
| token expired, offline | `warn` "Нужен интернет, чтобы войти" |
| dev offline provider (dev builds only) | `warn` "Режим разработчика: без входа" |

Username field: label "Имя игрока", placeholder "Например, Steve", validation on blur and on Play: 3–16 characters, latin letters, digits, `_`. Error text under the field (one line), value preserved. Saved automatically on valid blur. Hint (only when signed in with a different name): "В игре будет имя аккаунта: Steve".

Version select: items show id + meta ("Установлена" / "Не установлена" / "Не проверена" in `accent-2`). With "Показывать непроверенные версии" off (default), only supported versions are listed; with one supported version the select still renders (shows what will run) but has one item. Changing the version triggers `checking`.

### 5.2 Offline

- Manifest fetch failed but cache exists: thin banner, tone `warn`, icon WifiOff: **"Нет интернета. Показываем сохранённые версии."** Play works for installed versions if the session is still valid.
- No cache and offline: version select empty, status `error` "Не удалось загрузить список версий", primary "Повторить" (runs `CHECK`).
- Offline during install: install pauses into `error NETWORK_OFFLINE`; already downloaded files are kept; "Повторить" resumes.
- The banner disappears automatically on the next successful check (app regains focus → re-check, at most once per 30 s).

### 5.3 Error banner

Placed directly above the play bar, full width, `panel` fill, 1 px `danger` border, radius 8, padding 12/16. Content: icon (CircleAlert, `danger-text`), **title** (Jost 600 16, `text`), one-line **what to do** (`text-soft` 14), actions on the right: primary recovery action (from the error table), "Подробнее" (opens the log drawer on the Launcher tab), "Скопировать диагностику". Dismiss (X) returns to `idle`. Only one banner at a time; a new error replaces the old one. Copy is in §6.3.

### 5.4 Sign-in dialog (Microsoft device code)

```
┌ Вход через Microsoft ─────────────────────────────── [x] ┐
│ Нужен аккаунт Microsoft, где куплена Minecraft:           │
│ Java Edition. Можно попросить взрослого помочь.           │
│                                                            │
│ 1  Открой страницу microsoft.com/link                      │
│    [↗ Открыть страницу]                                    │
│                                                            │
│ 2  Введи этот код                                          │
│    ┌──────────────────────┐                                │
│    │   ABCD-EFGH      [⧉] │   code-bg, mono 28, code-text  │
│    └──────────────────────┘                                │
│                                                            │
│ ◌ Ждём, пока ты войдёшь… (код действует 15 мин)           │
├────────────────────────────────────────────────────────────┤
│                                              [ Отмена ]    │
└────────────────────────────────────────────────────────────┘
```

States: requesting code (code box shows skeleton, "Получаем код…"); waiting (above); success (dialog closes, toast "Готово! Привет, Steve", and if it was opened by Play, the play flow continues); expired ("Код устарел." + primary "Получить новый код"); errors `AUTH_NO_GAME`, `AUTH_XBOX_CHILD`, `AUTH_XBOX_NO_ACCOUNT`, `AUTH_APP_NOT_APPROVED`, `NETWORK_OFFLINE` shown inline inside the dialog with their copy from §6.3. Copy button → toast "Код скопирован". Focus starts on "Открыть страницу". Esc = Отмена (cancels the device flow).

### 5.5 Log drawer

Right `Sheet`, 560 px (full width < 900 px). Title "Журнал". Tabs: **Игра** (default while running) / **Лаунчер**. Body: `code-bg`, JetBrains Mono 13/1.5, selectable text, auto-scroll to bottom; scrolling up pauses auto-scroll and shows a "Вниз ↓" pill. stderr lines in `danger-text`, lines containing `WARN` in `accent-2`. Footer: "Скопировать диагностику", "Открыть папку журналов". Empty state (no game run yet): "Здесь появятся сообщения игры после запуска." Shortcut ⌘L toggles the drawer (shown in the icon tooltip).

### 5.6 Settings screen

```
┌──────────────────────────────────────────────────────────────────────┐
│ ● ● ●  [← Назад]   Настройки                                          │
├──────────────────────────────────────────────────────────────────────┤
│            Память для игры                                            │
│            [──────────●──────────────]  4 ГБ                          │
│            В компьютере 16 ГБ. Рекомендуем 4 ГБ.                      │
│            ────────────────────────────────────────                   │
│            Java                                                       │
│            (●) Автоматически  — рекомендуем                           │
│                ■ Java 21.0.13 · arm64 · скачана лаунчером             │
│            ( ) Свой файл Java                                         │
│                [/Library/Java/…/bin/java     ] [Выбрать…]             │
│            ────────────────────────────────────────                   │
│            Папка игры                                                 │
│            [~/Library/Application Support/MC World Launcher/game]     │
│            [Изменить…] [Открыть папку]                                │
│            Миры и скриншоты хранятся здесь. Лаунчер их не удаляет.    │
│            ────────────────────────────────────────                   │
│            Версии                                                     │
│            [ ○] Показывать непроверенные версии                       │
│            ────────────────────────────────────────                   │
│            Аккаунт       Steve (Microsoft)   [Выйти]                  │
│            Журналы       [Открыть папку журналов] [Скопировать диагн.]│
│            Лаунчер       MC World Launcher 0.1.0                      │
└──────────────────────────────────────────────────────────────────────┘
```

- Sections are separated by 1 px `border` lines, not cards (Playbook anti-pattern: card per section).
- **Memory slider:** min 1 ГБ, max = `floor(totalMemoryMb * 0.75 / 512) * 512` capped at 16 ГБ, step 0.5 ГБ; default `clamp(totalMemoryMb / 4, 2 ГБ, 4 ГБ)` rounded to 0.5 ГБ. Value label right of the slider. Arrow keys move one step; PageUp/PageDown 1 ГБ. Above 50 % of RAM the hint becomes `warn`: "Много памяти: компьютер может тормозить."
- **Java:** radio group. Auto shows the resolved Java (or "Скачаем при первом запуске"). Custom: readonly path input + "Выбрать…" (native file dialog). After choosing, the path is validated; result inline: `ok` "Java 21 · arm64 подходит" or the error copy for `JAVA_*` codes, and the setting is **not** saved while invalid.
- **Game directory:** readonly mono path, "Изменить…" (native folder dialog; rejects forbidden dirs with the `GAME_DIR_FORBIDDEN` message), "Открыть папку".
- **Unverified versions:** switch; hint "Эти версии могут не запуститься."
- **Account:** name + "Выйти" (ghost); signed out → "Войти через Microsoft".
- **Launcher version** from `app:info`.
- Changes save immediately when valid; a toast "Сохранено" appears only for game dir and Java changes (slider saves silently on release).
- While `installing`, `launching`, `running` or `stopping`: memory, Java and game directory controls are disabled with one line at the top: "Эти настройки можно менять, когда игра не запущена и не скачивается."
- Back: button, Esc, or ⌘[. Shortcut to open Settings: ⌘,.

### 5.7 Window close

- During `installing`: confirm dialog "Остановить скачивание? Скачанные файлы сохранятся, продолжим в следующий раз." [Продолжить скачивание] [Закрыть]. Default focus: continue.
- During `running`: close without asking; the game keeps running.

### 5.8 Keyboard and screen reader

- Tab order: top bar (logs, settings) → username → version → primary → banner actions (when present the banner comes before the play bar in DOM order).
- Enter on the focused primary button triggers it; no global Enter shortcut.
- One `aria-live="polite"` region in the play bar announces state changes ("Скачиваем игру, 25 процентов", "Игра запущена"). Errors use `role="alert"`.
- Every icon-only button has a Russian `aria-label` and a tooltip with the same text.
- Dialogs trap focus and return it to the opener.

## 6. Copy

### 6.1 Main screen and Settings

| Key | Русский (shipped) | English (reference) |
| --- | --- | --- |
| `app.title` | MC World Launcher | MC World Launcher |
| `hero.title` | Играй в **Minecraft!** | Play **Minecraft!** |
| `hero.subtitle` | Java Edition | Java Edition |
| `top.logs` | Журнал | Logs |
| `top.settings` | Настройки | Settings |
| `profile.label` | Имя игрока | Player name |
| `profile.placeholder` | Например, Steve | For example, Steve |
| `profile.error` | От 3 до 16 символов: латинские буквы, цифры и _ | 3–16 characters: Latin letters, digits and _ |
| `profile.accountHint` | В игре будет имя аккаунта: {name} | In game you will be {name} |
| `session.signedIn` | Microsoft: {name} | Microsoft: {name} |
| `session.signIn` | Войти через Microsoft | Sign in with Microsoft |
| `session.needOnline` | Нужен интернет, чтобы войти | Internet needed to sign in |
| `session.dev` | Режим разработчика: без входа | Developer mode: no sign-in |
| `version.label` | Версия | Version |
| `version.installed` | Установлена | Installed |
| `version.missing` | Не установлена | Not installed |
| `version.partial` | Установлена не полностью | Partly installed |
| `version.unverified` | Не проверена | Not verified |
| `version.checking` | Проверяем файлы… | Checking files… |
| `action.installPlay` | Установить и играть | Install and Play |
| `action.repairPlay` | Доустановить и играть | Finish install and Play |
| `action.play` | Играть | Play |
| `action.launching` | Запускаем… | Starting… |
| `action.cancel` | Отменить | Cancel |
| `action.stop` | Остановить игру | Stop game |
| `action.retry` | Повторить | Try again |
| `progress.java` | Скачиваем Java | Downloading Java |
| `progress.version` | Скачиваем игру · версия | Downloading game · version |
| `progress.libraries` | Скачиваем игру · библиотеки | Downloading game · libraries |
| `progress.assets` | Скачиваем игру · звуки и текстуры | Downloading game · sounds and textures |
| `progress.bytes` | {done} из {total} МБ | {done} of {total} MB |
| `progress.files` | {done} из {total} файлов | {done} of {total} files |
| `state.launching` | Запускаем игру… | Starting the game… |
| `state.running` | Игра запущена | Game is running |
| `state.runningFor` | идёт {minutes} мин | running for {minutes} min |
| `state.stopping` | Останавливаем… | Stopping… |
| `offline.banner` | Нет интернета. Показываем сохранённые версии. | No internet. Showing saved versions. |
| `settings.title` | Настройки | Settings |
| `settings.back` | Назад | Back |
| `settings.memory` | Память для игры | Game memory |
| `settings.memoryHint` | В компьютере {total} ГБ. Рекомендуем {rec} ГБ. | This computer has {total} GB. We recommend {rec} GB. |
| `settings.memoryHigh` | Много памяти: компьютер может тормозить. | That is a lot: the computer may slow down. |
| `settings.java` | Java | Java |
| `settings.javaAuto` | Автоматически | Automatic |
| `settings.javaAutoHint` | рекомендуем | recommended |
| `settings.javaManaged` | Java {version} · {arch} · скачана лаунчером | Java {version} · {arch} · downloaded by launcher |
| `settings.javaSystem` | Java {version} · {arch} · найдена на компьютере | Java {version} · {arch} · found on this computer |
| `settings.javaLater` | Скачаем при первом запуске | Will download on first launch |
| `settings.javaCustom` | Свой файл Java | Custom Java file |
| `settings.javaOk` | Java {major} · {arch} подходит | Java {major} · {arch} works |
| `settings.choose` | Выбрать… | Choose… |
| `settings.gameDir` | Папка игры | Game folder |
| `settings.gameDirHint` | Миры и скриншоты хранятся здесь. Лаунчер их не удаляет. | Worlds and screenshots live here. The launcher never deletes them. |
| `settings.change` | Изменить… | Change… |
| `settings.openFolder` | Открыть папку | Open folder |
| `settings.versions` | Версии | Versions |
| `settings.unverified` | Показывать непроверенные версии | Show unverified versions |
| `settings.unverifiedHint` | Эти версии могут не запуститься. | These versions may not start. |
| `settings.account` | Аккаунт | Account |
| `settings.signOut` | Выйти | Sign out |
| `settings.logs` | Журналы | Logs |
| `settings.openLogs` | Открыть папку журналов | Open logs folder |
| `settings.launcher` | Лаунчер | Launcher |
| `settings.busyLock` | Эти настройки можно менять, когда игра не запущена и не скачивается. | You can change these when the game is not running or downloading. |
| `diag.copy` | Скопировать диагностику | Copy diagnostics |
| `diag.copied` | Скопировано | Copied |
| `toast.saved` | Сохранено | Saved |
| `logs.title` | Журнал | Logs |
| `logs.game` | Игра | Game |
| `logs.launcher` | Лаунчер | Launcher |
| `logs.empty` | Здесь появятся сообщения игры после запуска. | Game messages will appear here after launch. |
| `logs.toBottom` | Вниз | Jump to latest |
| `close.title` | Остановить скачивание? | Stop downloading? |
| `close.body` | Скачанные файлы сохранятся, продолжим в следующий раз. | Downloaded files are kept; we will continue next time. |
| `close.keep` | Продолжить скачивание | Keep downloading |
| `close.quit` | Закрыть | Close |

### 6.2 Sign-in dialog

| Key | Русский | English |
| --- | --- | --- |
| `signin.title` | Вход через Microsoft | Sign in with Microsoft |
| `signin.intro` | Нужен аккаунт Microsoft, где куплена Minecraft: Java Edition. Можно попросить взрослого помочь. | You need a Microsoft account that owns Minecraft: Java Edition. You can ask a grown-up to help. |
| `signin.step1` | Открой страницу microsoft.com/link | Open microsoft.com/link |
| `signin.open` | Открыть страницу | Open page |
| `signin.step2` | Введи этот код | Enter this code |
| `signin.requesting` | Получаем код… | Getting a code… |
| `signin.waiting` | Ждём, пока ты войдёшь… (код действует {minutes} мин) | Waiting for you to sign in… (code valid for {minutes} min) |
| `signin.copied` | Код скопирован | Code copied |
| `signin.expired` | Код устарел. | The code expired. |
| `signin.newCode` | Получить новый код | Get a new code |
| `signin.success` | Готово! Привет, {name} | Done! Hi, {name} |
| `signin.cancel` | Отмена | Cancel |

### 6.3 Errors (title · what to do · primary action)

| Code | Title | What to do | Primary action |
| --- | --- | --- | --- |
| `NETWORK_OFFLINE` | Нет интернета | Проверь Wi-Fi и нажми «Повторить». Скачанное не пропадёт. | Повторить |
| `MANIFEST_UNAVAILABLE` | Не удалось загрузить список версий | Нужен интернет при первом запуске. | Повторить |
| `DOWNLOAD_FAILED` | Не получилось скачать файлы | Серверы Minecraft не ответили. Попробуй ещё раз через минуту. | Повторить |
| `CHECKSUM_MISMATCH` | Файл скачался с ошибкой | Нажми «Повторить», лаунчер скачает его заново. | Повторить |
| `DISK_FULL` | На диске нет места | Нужно около 1 ГБ свободного места. Освободи место и повтори. | Повторить |
| `PERMISSION_DENIED` | Нет доступа к папке | Выбери другую папку игры в настройках. | Открыть настройки |
| `GAME_DIR_FORBIDDEN` | Эта папка занята другим лаунчером | Выбери другую папку, чтобы не испортить игру в другом лаунчере. | Выбрать папку |
| `INSTALL_INCOMPLETE` | Игра скачалась не полностью | Нажми «Повторить», лаунчер докачает недостающее. | Повторить |
| `JAVA_NOT_FOUND` | Не нашли Java | Включи «Автоматически» в настройках Java, лаунчер скачает её сам. | Открыть настройки |
| `JAVA_INVALID` | Этот файл не похож на Java | Выбери файл java (обычно …/Contents/Home/bin/java) или включи «Автоматически». | Открыть настройки |
| `JAVA_WRONG_VERSION` | Нужна Java {required}, а выбрана Java {found} | Включи «Автоматически» или выбери Java {required}. | Открыть настройки |
| `JAVA_WRONG_ARCH` | Эта Java не для твоего компьютера | Нужна Java для {arch}. Включи «Автоматически». | Открыть настройки |
| `JAVA_DOWNLOAD_FAILED` | Не получилось скачать Java | Проверь интернет и нажми «Повторить». | Повторить |
| `AUTH_REQUIRED` | Нужно войти | Войди через Microsoft, чтобы играть. | Войти через Microsoft |
| `AUTH_CANCELLED` | Вход отменён | Можно войти позже. | Войти через Microsoft |
| `AUTH_EXPIRED` | Вход устарел | Войди ещё раз. | Войти через Microsoft |
| `AUTH_FAILED` | Не получилось войти | Попробуй ещё раз. Если не выходит, скопируй диагностику для взрослого. | Повторить |
| `AUTH_NO_GAME` | На этом аккаунте нет Minecraft: Java Edition | Войди в аккаунт, где игра куплена. | Войти в другой аккаунт |
| `AUTH_XBOX_CHILD` | Нужно разрешение взрослого | Детский аккаунт Microsoft нужно добавить в семью. Попроси взрослого открыть family.microsoft.com. | Открыть страницу |
| `AUTH_XBOX_NO_ACCOUNT` | У аккаунта нет профиля Xbox | Открой xbox.com, войди и создай профиль, потом повтори. | Открыть страницу |
| `AUTH_APP_NOT_APPROVED` | Вход пока не работает | Лаунчер ещё ждёт разрешения от Minecraft. Мы уже знаем об этом. | — |
| `ALREADY_RUNNING` | Игра уже запущена | Закрой её или нажми «Остановить игру». | — |
| `LAUNCH_FAILED` | Игра не запустилась | Открой журнал или скопируй диагностику для взрослого. | Повторить |
| `GAME_CRASHED` | Игра закрылась с ошибкой (код {code}) | Попробуй запустить ещё раз. Подробности в журнале. | Играть |
| `SETTINGS_INVALID` | Настройку не удалось сохранить | {field}: {reason} | — |
| `UNKNOWN` | Что-то пошло не так | Скопируй диагностику и покажи взрослому. | Повторить |

"Подробнее" and "Скопировать диагностику" are always present on the banner, in addition to the primary action.

## 7. Assets

- `resources/icon.png|icns|ico`: MC World logo (`MC-World/public/mc-world-icon.png`, 512 × 512), copied, not modified.
- `src/renderer/assets/logo.png`: same image at 64 × 64 for the top bar (28 px displayed, radius 4).
- `src/renderer/assets/hero.svg`: original pixel landscape, viewBox 1000 × 400, `preserveAspectRatio="xMidYMax slice"`: dark sky gradient, a row of blocky hills in the grass palette, dirt layer with darker "pixels", a few pixel clouds in `#3d424a`, kept out of the top-left title area (left 40 % × top 45 %). No Mojang textures, no characters. Optional slow cloud drift (60 s loop) disabled under reduced motion. Question 4 in ARCHITECTURE.md covers replacing it with provided art.

## 8. Design review checklist (run in PLAN step 17)

- [ ] Primary path with realistic data: fresh install → sign in → install → play → stop, at 1000 × 650 and 800 × 550.
- [ ] Every row of the §5.1 matrix and every §6.3 error reachable and readable (errors can be forced with the debug env vars in PLAN step 12).
- [ ] Keyboard-only run of the whole flow; focus visible everywhere; dialogs return focus.
- [ ] VoiceOver (macOS) announces state changes and errors.
- [ ] Contrast spot-checks match §3.4; nothing uses `muted` on `panel-2`.
- [ ] Reduced motion: no animation.
- [ ] Copy matches §6 exactly; no English strings in the UI.
