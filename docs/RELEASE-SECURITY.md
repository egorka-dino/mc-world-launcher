# Release security: trust model, signing key, GitHub settings

How an update reaches a player, what each step trusts, and what the repository owner must configure on GitHub. The code side is in
[ARCHITECTURE.md](ARCHITECTURE.md) §14; this file is the operating manual.

## Trust model

| Step | Where | What it trusts | What stops a bad release |
| --- | --- | --- | --- |
| Tag | GitHub | people with write access | **Tag ruleset** (only maintainers create `v*`; no update/delete) |
| Build | `release.yml` job `build`, environment `release` | the commit | the commit must be an **ancestor of `origin/main`**, tag = `package.json` version, typecheck/lint/test, production-bundle check |
| Verify | same job | the build output | `latest-mac.yml` against the real files (size, SHA-512), the zip **extracted and checked** (signature, bundle id, both architectures, version, URL scheme, no e2e hooks, update public key present), then the dmg's app |
| Sign | job `release`, environment `release` | the verified artifact | the **manifest signing key** (secret `MCWL_UPDATE_SIGNING_KEY`, only in that one step); the step fails when the secret is not the key that belongs to the public key in the app |
| Publish | same job | the signed assets | tag must still point at the built commit and all macOS and Windows assets must be present before publication |
| Update | the player's launcher | the embedded public key | validate the platform's Ed25519 manifest before downloading; validate the payload before extraction or execution |

`update-manifest.json` is `{"schema":1,"product":"mc-world-launcher","version":…,"file":"MC-World-Launcher-mac-universal.zip","size":…,"sha512":…}`
and `update-manifest.json.sig` is the base64 ed25519 signature over **the exact bytes** of that file. The launcher requires the manifest
to agree with `latest-mac.yml` (version, file name, size, hash). Someone who can edit release assets but does not hold the private key
can therefore not make a launcher install anything: they can only make updates fail.

The macOS and Windows manifests include an optional `notesSha256` for `release-history.json`. The launcher verifies this digest before displaying the notes. If the history cannot be verified or loaded, the binary still follows the usual signature and download checks. The first-launch dialog uses the changelog bundled in the installed app.

Windows reads `latest.yml` and verifies `update-manifest-windows.json` with its corresponding `.sig`. The Windows manifest describes the NSIS installer and includes SHA-256 in addition to SHA-512. The download checks both digests and the size. Before executing the staged file, the launcher rechecks its SHA-256 and size. The launcher passes the NSIS installer `--updated /S /currentuser` after confirming the running copy matches its per-user registration.

The app bundle keeps its **ad-hoc** signature (no Developer ID). That signature proves integrity only, not who made the bundle, which is
exactly why the manifest signature exists.

## Settings Quark (the repository owner) applies on GitHub

1. **Environment `release`** — Settings → Environments → New environment → `release`.
   * Deployment branches and tags: **Selected branches and tags** → add branch `main` and tag pattern `v*`.
   * Required reviewers: optional but recommended for the first releases (a person approves each run; the `build` and the `release` job each
     ask once). Leave "Prevent self-review" off when only one maintainer exists.
   * Environment secrets (not repository secrets): **`MCWL_UPDATE_SIGNING_KEY`** = the full contents of the private key file
     (`-----BEGIN PRIVATE KEY-----` … `-----END PRIVATE KEY-----`, from `~/.config/mcwl/update-signing-key.pem` on the machine that generated it).
     Optional, only when a Developer ID exists: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.
   * **Do not** create `MCWL_UPDATE_SIGNING_KEY` as a repository or organization secret: only the environment may hold it.
2. **Tag ruleset** — Settings → Rules → Rulesets → New tag ruleset: name `release tags`, enforcement **Active**, target tags matching `v*`,
   rules **Restrict creations**, **Restrict updates**, **Restrict deletions** (and optionally **Require signed commits**), bypass list: only the
   maintainers who may release. This is what keeps "anyone with write access can publish" from being true.
3. **Branch protection / ruleset for `main`** — require a pull request (or at least restrict who can push) and block force pushes and
   deletion. The ancestry check is only as strong as `main`.
4. **Actions permissions** — Settings → Actions → General: workflow permissions **Read repository contents** by default (the workflows ask for
   `contents: write` only in the `release` job); "Allow GitHub Actions to create and approve pull requests" off; fork pull request workflows
   without secrets (default).
5. After the first release, check Actions → the run → `release` job → the "Sign the update manifest" step succeeded, and that the release has
   `update-manifest.json` and `update-manifest.json.sig`.

## The signing key

* Algorithm: **ed25519**, Node `crypto` only (no native dependency). Public key: `build/update-public-key.pem`, embedded in the app as
  `UPDATE_PUBLIC_KEY` in `src/shared/updateKey.ts` (a unit test keeps the two equal). Private key: never in the repository.
* Generate a pair (once, or on rotation):

  ```sh
  node -e "
  const c=require('crypto'),fs=require('fs'),os=require('os'),path=require('path');
  const {publicKey,privateKey}=c.generateKeyPairSync('ed25519');
  const f=path.join(os.homedir(),'.config/mcwl/update-signing-key.pem');
  fs.mkdirSync(path.dirname(f),{recursive:true,mode:0o700});
  fs.writeFileSync(f,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  fs.writeFileSync('build/update-public-key.pem',publicKey.export({type:'spki',format:'pem'}));
  console.log(publicKey.export({type:'spki',format:'der'}).toString('base64'));"
  ```

  Put the printed base64 into `UPDATE_PUBLIC_KEY`. Never print or paste the private key anywhere.
* Sign by hand (for example a local test): `node scripts/sign-update-manifest.mjs <dist-folder> <version> --key-file <pem>`.

### Rotation

A launcher only trusts the key it was built with, so a key change must be rolled out **through the old key**:

1. Generate the new pair (the commands above write the public half to `build/update-public-key.pem` — keep the old file for now: copy the new
   public key aside instead of overwriting it).
2. **Release N** (signed, as usual, with the **old** key): add the new public key as a second entry of `UPDATE_PUBLIC_KEYS` in
   `src/shared/updateKey.ts`. Launchers accept either key (`verifyManifest` tries each).
3. Wait until players have updated to N (weeks; the Settings screen shows the version).
4. Replace the environment secret `MCWL_UPDATE_SIGNING_KEY` with the new private key, put the new public key into `build/update-public-key.pem` and
   `UPDATE_PUBLIC_KEY` (and make it the only entry of `UPDATE_PUBLIC_KEYS`), then **release N+1** signed with the new key. The release job refuses to
   publish when the secret does not match `build/update-public-key.pem`, so a half-done rotation fails loudly.
5. Players who skipped N cannot verify N+1 and see a failed check; they install N+1 by hand from the download page (the manual path always works).

**Compromise of the private key:** remove the secret from the environment at once, generate a new pair and publish a launcher release that
embeds the new public key. Because old launchers trust only the old key, that release (and the ones after it) must be installed **by hand**
from the download page; announce it on the site. Until then an attacker with the old key and the ability to publish release assets could push
an update, which is why the tag ruleset and the `release` environment matter as the first line of defence.

## What is not covered

* A person who can both merge to `main` and approve the `release` environment can still publish; that is a process question, not code.
* GitHub itself (it serves the assets and the workflow). The manifest signature protects against asset tampering after the build, not
  against a malicious build.
* Developer ID signing and notarization are separate and optional (secrets `CSC_*`, `APPLE_*` in the `release` environment).
