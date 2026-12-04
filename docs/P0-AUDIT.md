# P0 audit: pre-publication check (findings only)

Date: 2026-12-04. Scope: `main` at `df880f1` plus branch `egorka-dino/launcher-v02` (36 commits in total, 1 branch + `origin/main`, no tags). This file only records findings. Nothing was rewritten, redacted or reconfigured; the owner decides D1/D2 and the redactions listed below. Findings do not repeat the personal data itself.

## 1. Secrets in all history

| Check | Result |
| --- | --- |
| `gitleaks git --log-opts="--all" --redact -v` (gitleaks 8.x via Homebrew, 36 commits) | 3 findings, **all false positives** (see below) |
| `trufflehog git file://. --results=verified,unknown` (3.100.1) | 0 verified, 0 unverified |
| `git log --all -p \| grep -E 'eyJ…\|ghp_\|github_pat_\|xox[bp]-\|AKIA\|BEGIN … PRIVATE KEY\|CSC_\|APPLE_APP_SPECIFIC'` | Only the secret *names* `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` in `release.yml`, `electron-builder.yml` comments and docs; plus one `eyJ…` string, the fake JWT in `tests/unit/redact.test.ts` |

The 3 gitleaks findings are all in `tests/unit/redact.test.ts` (the redactor's tests): a deliberately fake JWT (the well-known jwt.io sample) and two synthetic `SYNTH-SECRET-…` style fixtures matched by `generic-api-key`. No real credential. If the repo should scan clean, a `.gitleaks.toml` allow-list for that one file is enough (not added: audit only).

**Verdict: no real secret in history. Nothing to rotate.**

## 2. Personal data in the current tree

`git grep -nIiE '/Users/|/home/|/private/tmp|/tmp/mcwl|@gmail|@aristek|MacBook|M1 Pro|orca|chat-scratch'` plus a read-through of README, `spec.md`, `docs/*.md`.

No e-mail addresses, no real home paths (`/Users/<real name>`), no machine names anywhere in the tree. Hits:

| Where | What | Action suggested |
| --- | --- | --- |
| `docs/ACCEPTANCE.md` line 4 | Test machine model and chip, RAM, macOS build number | Reduce to «Apple Silicon Mac, macOS 27.2» |
| `docs/ACCEPTANCE.md` lines 91, 98 (and nearby) | a screenshot folder under `/tmp` screenshot folder (not committed) | Replace with «a temp folder»; harmless otherwise |
| `docs/SPIKE.md` line 5 | Same machine description | Same reduction |
| `docs/SPIKE.md` line 89 | Audio device name the audio device name in a log excerpt | Replace with `<device>` |
| `README.md` line 95 | `/tmp/mcwl` in a dev example | Harmless (generic temp dir) |
| `/Users/kid`, `/Users/Player` in `tests/**` and `src/renderer/dev/fakeBridge.ts` | Fake users used as test fixtures | Harmless |
| `…/Contents/Home/bin/java` and similar | Matched `/home/` because the search is case-insensitive | False positive |
| `docs/PLAN-v0.2.md` | Contains the grep pattern itself | False positive |

`orca`, `chat-scratch`, `@gmail`, `@aristek`: no hits in the tree. The `.gitignore` already excludes `.env*`, `*.log`, `dist/`, `.spike/`.

Names of people: «owner» (decisions, in `docs/ARCHITECTURE.md`, `docs/ACCEPTANCE.md`, `docs/PLAN-v0.2.md`, one commit subject `6d2d442`) and the GitHub login `egorka-dino` (repo URL, `README`, author name). The login is already public by design. First names: **the owner to decide**, default keep.

## 3. Personal data in history

| Check | Result |
| --- | --- |
| Authors/committers (`git log --all --format='%an %ae %cn %ce' \| sort -u`) | One identity on all 36 commits: login `egorka-dino` with a **personal Gmail address** as both author and committer e-mail. Once the repo is public this is visible and scrapeable → **D1** |
| Commit messages (`git log --all --format=%B`) | No paths, e-mails or machine names. Only mention: a first name in one subject |
| Files that ever existed (`--diff-filter=A`, `--diff-filter=D`) | No deleted files. No images in history except `resources/icon.icns`, `resources/icon.png` (MC World logo, already public on the site). `docs/mockups/play.html` is plain HTML with no embedded `data:image`. No screenshots |
| Remote | `origin` uses an SSH host alias (`github-egor`) in the local git config only; not part of history |

## 4. Third-party content

- No Mojang files in the repo or bundle (ARCHITECTURE §6.3).
- `resources/icon.*` is the MC World logo.
- `patches/@xmcl__unzip@2.2.0.patch` is a patch against MIT-licensed upstream code; check it before the flip that the patch only contains the diff (no copied license-bearing blocks without the header).

## 5. Decisions and settings left for the owner / the release manager

1. **D1** rewrite the commit e-mail to the GitHub no-reply address before the flip (`git filter-repo --mailmap`, force-push all branches, re-clone every worktree) or keep. Turning on "Keep my email addresses private" and "Block command line pushes that expose my email" in the account settings is needed in both cases for future commits.
2. **D2** license: none by default (README line to be added at flip time).
3. First names in docs: keep or remove.
4. Redactions of §2 (machine model, screenshot folder, audio device name; applied in the redaction commit), about five lines in `docs/ACCEPTANCE.md` and `docs/SPIKE.md`; not applied because this task was audit-only.
5. Optional `.gitleaks.toml` allow-list for `tests/unit/redact.test.ts`.
6. Repository settings at the flip (plan P0 step 5): fork-PR approval, read-only default token, `v*` tag ruleset, `main` protection, secret scanning with push protection, Dependabot alerts.
