# Installer and In-App Updates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Editing Suite installs from `EditingSuite-Setup-<version>.exe` and updates itself from GitHub Releases: a startup notice, a **Check for updates** button, and **Update now**, which runs the new installer.

**Architecture:** Main-process modules work with injected I/O:
- `release-info` answers "what am I, where do updates live";
- `updates` checks GitHub;
- `update-install` downloads, verifies and launches the installer.

They are exposed through a guarded IPC (`suite.updates.*`). A shell-wide update bar and a Settings box use them. An Inno Setup script builds the installer, and PowerShell scripts build it and publish releases with `gh`.

**Tech Stack:** Node/Electron 36 (CommonJS, no npm deps, `node --test`), Inno Setup 6 (`ISCC.exe`), PowerShell 7, GitHub CLI.

**Spec:** `docs/superpowers/specs/2026-12-07-installer-and-updates-design.md`

## Global Constraints

- Repo: `ferdousutsho1/editing-suite-for-davinci-resolve` (public). The owner and repo live only in `plugin/core/release-info.js`.
- Asset names: `EditingSuite-Setup-<version>.exe` and `EditingSuite-Setup-<version>.exe.sha256`. Tags are `v<version>`. The first release is `1.0.0`.
- Version sources kept in step: `plugin/manifest.xml` `<Version>`, `plugin/package.json` `version`, root `package.json` `version`.
- Plugin folder: `%ProgramData%\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.editingsuite.resolve`.
- `WorkflowIntegration.node` is never shipped. It is copied at install from `%ProgramData%\Blackmagic Design\DaVinci Resolve\Support\Developer\Workflow Integrations\Examples\SamplePlugin\WorkflowIntegration.node`.
- The installer never closes Resolve (`CloseApplications=no`). User data (`%APPDATA%\EditingSuite`, `%LOCALAPPDATA%\EditingSuite`) is never touched.
- Download hosts: https only, on `github.com`, `api.github.com` or `*.githubusercontent.com`, redirects included.
- The startup check runs at most once per 24 h and only when it is switched on (default on). A failed startup check is silent.
- Release notes and URLs from GitHub are untrusted. They are shown with `textContent`, and links open only when they are https on `github.com`.
- A dev install (the plugin folder is a junction or symlink) shows "Developer install" and never checks or updates.
- Settings keys (flat, the builder's call in place of the spec's nested object):
  - `updateCheckOnStartup: true` (renderer-writable);
  - `updateSkippedVersion: ''` (renderer-writable, `''` or `X.Y.Z`);
  - `updateLastCheckedAt: 0` (main only).
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push, publish or rewrite history without the user's explicit OK in chat (Task 8).

## Review Focus

1. **Offline or GitHub unreachable at startup:** no notice, no error toast, and the app opens normally. (Task 2 test `startup check failure is silent`.)
2. **GitHub API rate limit (403/429) or a repo with no releases (404):** a manual check shows a plain message, not "HTTP 403". (Task 2 test `maps 403/404/network errors to messages`.)
3. **A release missing the .exe or the .sha256, or a checksum mismatch:** no download is run, the file is deleted, and the message says the update couldn't be verified. (Task 3 tests `missing asset` and `checksum mismatch deletes file`.)
4. **The user declines the UAC prompt:** "Update cancelled", the old version keeps working, and Update now can be tried again. (Task 3 test `declined UAC resolves CANCELLED`.)
5. **The installer is run on the dev machine, where the plugin folder is a junction into the repo:** only the link is removed, and no repo file is written or deleted. (Task 6 manual check M2, plus the Task 1 test `isDevInstall true for a junction`.)

---

### Task 1: Release info, dev-install detection, update settings

**Files:**
- Create: `plugin/core/release-info.js`
- Modify: `plugin/core/settings.js` (DEFAULTS), `plugin/core/settings-validators.js`, `plugin/ui/dev/mock-suite.js`
- Test: `tests/release-info.test.js`, `tests/settings-validators.test.js`, `tests/settings.test.js`

**Interfaces:**
- Produces:
  - `OWNER = 'ferdousutsho1'`, `REPO = 'editing-suite-for-davinci-resolve'`;
  - `LATEST_URL` (`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`), `RELEASES_PAGE` (`https://github.com/${OWNER}/${REPO}/releases`);
  - `currentVersion(): string`, read from `plugin/package.json`;
  - `parseVersion(s): [major, minor, patch] | null`, which accepts an optional leading `v` and rejects pre-release suffixes;
  - `compareVersions(a, b): -1 | 0 | 1`;
  - `isDevInstall(pluginDir, fs = require('fs')): boolean`, true when `fs.lstatSync(pluginDir).isSymbolicLink()` or `fs.realpathSync(pluginDir) !== path.resolve(pluginDir)`, false on any error;
  - `pluginDir()`: `path.resolve(__dirname, '..')`.

- [ ] **Step 1: Write the failing tests**
  - `parseVersion`: `'v1.2.3'` → `[1,2,3]`, `'1.0.0'` → `[1,0,0]`, and `'1.0.0-beta'`, `'1.0'`, `''`, `null` → `null`.
  - `compareVersions`: `('1.0.10','1.0.9') === 1`, `('v1.0.0','1.0.0') === 0`, `('0.9.9','1.0.0') === -1`.
  - `isDevInstall true for a junction`: a fake fs whose `lstatSync().isSymbolicLink()` returns false but whose `realpathSync` returns `'G:\\repo\\plugin'` for `'C:\\ProgramData\\x'` → true. A plain folder → false. A throwing fs → false.
  - `currentVersion()` equals `require('../plugin/package.json').version`.
  - Validators: `updateCheckOnStartup` accepts booleans only; `updateSkippedVersion` accepts `''` and `'1.2.3'` and rejects `'v1.2.3'`, `'abc'` and `7`; `updateLastCheckedAt` is not renderer-writable: `validateSettingsPatch({updateLastCheckedAt: 5})` deep-equals `{}` (unknown keys are dropped).
  - `settings.test.js`: the defaults include the three keys with `true`, `''` and `0`.

- [ ] **Step 2: Run them and confirm they fail.** Run `node --test tests/release-info.test.js tests/settings-validators.test.js tests/settings.test.js`. Expected: FAIL (module not found, missing keys).

- [ ] **Step 3: Implement.** Write `release-info.js` as specified in Interfaces. Add the three defaults to `DEFAULTS()` and the two validators (`bool`; `v === '' || /^\d+\.\d+\.\d+$/.test(v)`). Add the keys to the mock suite's settings.

- [ ] **Step 4: Run all tests.** Run `npm test`. Expected: all pass.

- [ ] **Step 5: Commit.** `feat(updates): release info, dev-install detection, update settings`

---

### Task 2: Update check (`core/updates.js`)

**Files:**
- Create: `plugin/core/updates.js`
- Test: `tests/updates.test.js`

**Interfaces:**
- Consumes: Task 1's `LATEST_URL`, `parseVersion`, `compareVersions`.
- Produces `createUpdates({ fetchJson, settings, currentVersion, isDev, now = Date.now })`, returning `{ check({ manual }): Promise<Result>, last(): Result|null }`.
  - `fetchJson(url)` resolves to parsed JSON or rejects with `.code` (`'NOT_FOUND'`, `'KEY_REJECTED'` for 401/403, `'RATE_LIMITED'`, a network error with no code).
  - `Result` is one of:
    - `{ status: 'dev', current }`
    - `{ status: 'skipped-check' }`, a startup check not due
    - `{ status: 'up-to-date', current, latest }`
    - `{ status: 'available', current, latest, notes, publishedAt, pageUrl, asset: { name, url, size }, sha256Url, skipped: boolean }`
    - `{ status: 'error', message }`
  - `pickAsset(release, version)` (exported) gives `{ asset, sha256Url } | null`.

Rules:
- **Dev install:** a dev install always returns `dev`.
- **When the startup check runs:** a startup check (`manual: false`) runs only if `settings.get().updateCheckOnStartup` is true and `now() - updateLastCheckedAt >= 24h`. Otherwise it returns `skipped-check`.
- **The last-checked time:** every network attempt sets `updateLastCheckedAt = now()` through `settings.update`, success or failure.
- **The release fields:**
  - `notes` is `release.body`, a string clipped to 20000 characters;
  - `pageUrl` is `release.html_url` only when it starts with `https://github.com/`, else `RELEASES_PAGE`;
  - `skipped` is `latest === settings.updateSkippedVersion`.
- **The assets:** the asset URL and the sha256 URL must pass `allowedHost(url)` (exported: https, and the host is `github.com`, `api.github.com` or ends with `.githubusercontent.com`). Otherwise the result is the error "This update couldn't be verified."
- **The message map:**
  - `NOT_FOUND`: "No releases have been published yet."
  - `RATE_LIMITED`/`KEY_REJECTED`: "GitHub is busy. Try again in a few minutes."
  - Anything else: "Couldn't reach GitHub. Check your internet connection."

- [ ] **Step 1: Write the failing tests** (fake `fetchJson`, fake settings `{get, update}`):
  - `newer release is available with its asset and sha256`: tag `v1.2.0` with the assets `EditingSuite-Setup-1.2.0.exe` (`browser_download_url` `https://github.com/.../EditingSuite-Setup-1.2.0.exe`, size 123) and `.exe.sha256`, and current `1.0.0`. Expect `status: 'available'`, `latest: '1.2.0'`, `asset.size === 123`.
  - `same or older is up-to-date`: tags `v1.0.0` and `v0.9.0` against current `1.0.0`.
  - `missing asset`: a release with only a `.zip` gives `status: 'error'`, message "This update couldn't be verified."
  - `asset on another host is refused`: `browser_download_url` `https://evil.example/x.exe` gives the same error.
  - `startup check runs once per 24h`: `updateLastCheckedAt = now - 1h` gives `skipped-check` and `fetchJson` is not called. At `now - 25h` it is called once, and `settings.update` receives `{updateLastCheckedAt: now}`.
  - `startup check off`: `updateCheckOnStartup: false` gives `skipped-check`. `manual: true` still checks.
  - `skipped version is flagged`: `updateSkippedVersion: '1.2.0'` gives `skipped: true`.
  - `maps 403/404/network errors to messages`: the three messages above.
  - `startup check failure is silent`: the startup result is `status: 'error'` and `check` does not throw. (The UI ignores startup errors; see Task 5.)
  - `dev install never fetches`: `isDev: true` gives `status: 'dev'`, with `fetchJson` not called.
  - `notes are clipped and pageUrl is github only`: `html_url` `javascript:x` gives `RELEASES_PAGE`.

- [ ] **Step 2: Run them and confirm they fail.** Run `node --test tests/updates.test.js`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement `createUpdates`, `pickAsset` and `allowedHost` in `plugin/core/updates.js`.** Look up assets by exact name in `release.assets[].name`.

- [ ] **Step 4: Run the tests.** Run `node --test tests/updates.test.js`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(updates): check GitHub's latest release`

---

### Task 3: Download, verify, launch (`core/update-install.js`)

**Files:**
- Create: `plugin/core/update-install.js`
- Test: `tests/update-install.test.js`

**Interfaces:**
- Consumes: Task 2's `allowedHost`; `fetchToFile` from `plugin/core/tools.js` (its options are `get, timeoutMs, stallMs, maxRedirects, name, httpsOnly, maxBytes, onProgress, signal`).
- Produces:
  - `UPDATES_DIR = path.join(os.tmpdir(), 'EditingSuite', 'updates')`.
  - `downloadInstaller({ asset, sha256Url, dir = UPDATES_DIR, get, fetchText, fs, onProgress, signal }): Promise<string>`, resolving to the verified file path.
    - `get` is https.get-compatible.
    - `fetchText(url): Promise<string>` reads the `.sha256` file, whose first token is 64 hex characters.
  - `sha256File(file, fs): Promise<string>`.
  - `launchInstaller(file, { spawn }): Promise<{ ok: true } | { ok: false, code: 'CANCELLED' | 'FAILED', exitCode? }>`.
  - `cleanupOld(dir, currentVersion, fs)` deletes `EditingSuite-Setup-*.exe` files whose version is `<= currentVersion`, plus every `*.part` file.

Behaviour:
- **Before downloading:**
  - Refuse when `!allowedHost(asset.url)`.
  - Download to `<dir>/<asset.name>.part`, through a `get` wrapper that errors on any hop to a host that fails `allowedHost` (as in `apps/open-shelf/capture.js`).
  - Use `httpsOnly: true`, `maxBytes: asset.size + 1024`, `maxRedirects: 5`.
- **Verifying:** after the download, rename the file to `<dir>/<asset.name>`. Then check that its size equals `asset.size` and its sha256 equals the expected hash (case-insensitive). On a mismatch, delete the file and throw `.code = 'VERIFY_FAILED'`, "This update couldn't be verified."
- **Launching:**
  - `spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true })`.
  - The script runs `Start-Process -FilePath <file> -ArgumentList '/SILENT','/SUPPRESSMSGBOXES','/NORESTART' -Verb RunAs -Wait -PassThru` and writes `EXIT:<code>`.
  - A `catch` writes `CANCELLED` (a declined UAC throws "The operation was canceled by the user").
  - The file path is passed through an environment variable (`ES_INSTALLER`), never put into the script text.

- [ ] **Step 1: Write the failing tests**, with fake `get` emitting a response stream, fake `spawn` emitting stdout and `close`, and a temp dir:
  - `downloads, renames and verifies`: the body `'abc'`, the size 3 and the matching sha256 resolve to `<dir>/EditingSuite-Setup-1.2.0.exe`. No `.part` is left.
  - `checksum mismatch deletes file`: the wrong hash rejects with `code 'VERIFY_FAILED'` and leaves no file.
  - `size mismatch is refused`: the same result.
  - `redirect to another host is refused`: the fake `get` answers 302 to `https://evil.example/x`, so it rejects and leaves no file.
  - `declined UAC resolves CANCELLED`: stdout `CANCELLED` gives `{ok:false, code:'CANCELLED'}`.
  - `installer exit 0 is ok, other codes FAILED`: `EXIT:0` gives `{ok:true}`, and `EXIT:5` gives `{ok:false, code:'FAILED', exitCode:5}`.
  - `path goes through the environment`: the spawn's `options.env.ES_INSTALLER` is the file, and the `-Command` text doesn't contain it.
  - `cleanupOld keeps newer installers`: with current `1.2.0`, files `…-1.1.0.exe`, `…-1.2.0.exe`, `…-1.3.0.exe` and `x.part` leave only `…-1.3.0.exe`.

- [ ] **Step 2: Run them and confirm they fail.** Run `node --test tests/update-install.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement the four functions in `plugin/core/update-install.js`.**

- [ ] **Step 4: Run the tests.** Run `node --test tests/update-install.test.js`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(updates): download, verify and launch the installer`

---

### Task 4: IPC, preload, main wiring

**Files:**
- Create: `plugin/core/updates-ipc.js`
- Modify: `plugin/main.js`, `plugin/preload.js`
- Test: `tests/updates-ipc.test.js`

**Interfaces:**
- Consumes: Tasks 1 to 3.
- Produces `registerUpdatesIpc(ipcMain, { updates, install, getWindow, allowedSenderUrl, currentVersion, isDev, openExternal })`, registered through `guardIpcMain`. Here `install` is `{ downloadInstaller, launchInstaller }` already bound to real I/O.
  - The IPC handlers:
    - `updates:info` → `{ version, dev }`;
    - `updates:check(manual: boolean)` → Result (Task 2);
    - `updates:install()` → `{ ok } | { ok:false, code, message }`. It uses the last `available` result. It sends progress events, downloads, then launches, and refuses with "Check for updates first." when the last result isn't `available`. Only one install runs at a time, and a second call gets `{ok:false, code:'BUSY'}`.
    - `updates:cancel()` aborts a running download.
    - `updates:openPage(url)` opens the page only when `url` starts with `https://github.com/`.
  - The event `updates:progress`, `{ phase: 'download'|'verify'|'install', received?, total? }`, goes to `getWindow().webContents`.
  - Preload: `suite.updates = { info, check, install, cancel, openPage, onProgress }`.
  - Messages for the UI:
    - `CANCELLED`: "Update cancelled."
    - `FAILED`: "The update didn't finish. Your current version still works."
    - `VERIFY_FAILED`: its own message.
    - On success: `{ok:true, version}`.
- `main.js`:
  - Build `updates` with `fetchJson` from `createHttp({ fetch: net.fetch })`'s JSON getter, uncached (the update check uses its own http instance with `ttlMs: 0`), `currentVersion()` and `isDevInstall(pluginDir())`.
  - Build `install` with `https.get`, `fs`, `child_process.spawn`, and `fetchText` from the same http instance.
  - Call `cleanupOld(UPDATES_DIR, currentVersion(), fs)` once at start, catching errors.

- [ ] **Step 1: Write the failing tests** with a fake ipcMain recording the handlers, a fake sender URL and fake `updates`/`install`:
  - `install refuses without an available check`;
  - `install downloads then launches and reports progress`: progress phases `download`, `verify`, `install` in order;
  - `second install while running is BUSY`;
  - `declined UAC maps to Update cancelled.`;
  - `openPage only opens github https`;
  - `info reports version and dev`.

- [ ] **Step 2: Run them and confirm they fail.** Run `node --test tests/updates-ipc.test.js`.

- [ ] **Step 3: Implement `updates-ipc.js`, then wire `main.js` and `preload.js`.**

- [ ] **Step 4: Run all tests.** Run `npm test`. Expected: all pass, and `tests/csp.test.js` is unaffected.

- [ ] **Step 5: Commit.** `feat(updates): IPC and main-process wiring`

---

### Task 5: UI (update bar, What's new, Settings box)

**Files:**
- Create: `plugin/ui/updates/update-bar.js`, `plugin/ui/updates/updates.css`
- Modify: `plugin/ui/index.html`, `plugin/ui/preview.html` (scripts and css), `plugin/ui/shell.js` (a slot for the bar above the app host), `plugin/ui/settings/general-panel.js` (the Updates box), `plugin/ui/dev/mock-suite.js` (`suite.updates` mock with `?update=1` showing an available 1.2.0)

**Interfaces:**
- Consumes: Task 4's `suite.updates.*`.
- Produces `globalThis.Updates = { checkNow(): Promise<Result>, show(result) }`, used by the Settings box.

Behaviour:
- **On start:** call `suite.updates.info()`, then `check(false)`.
  - On `available`, and not `skipped`, show the bar: "Editing Suite {latest} is available." with **What's new**, **Update now** (primary), **Skip this version**, and **×** (hides it for this session).
  - `error`, `up-to-date` and `skipped-check` show nothing.
- **What's new** opens a Shell sheet or confirm-style modal. The release notes go in a `<pre>`-like block via `textContent`, with a "View on GitHub" button that calls `openPage(pageUrl)`.
- **Skip this version** saves `updateSkippedVersion: latest` with `suite.settings.update` and hides the bar.
- **Update now:**
  - While downloading, the bar shows "Downloading update… NN%" with Cancel.
  - On verify it shows "Checking the download…".
  - On install it shows "Installing… keep this window open. Windows will ask for permission."
  - On success: "Updated to {v}. Close and reopen Editing Suite to use it."
  - On failure or cancel: the message, and the bar returns to Update now.
- **Settings › General › Updates box** (the same `tool-box` pattern as yt-dlp):
  - It shows "Version {v}", or "Developer install (updates are off)".
  - It has a **Check for updates** button (disabled for a dev install) and a toggle "Check for updates on startup" (`updateCheckOnStartup`).
  - Check results:
    - **Up to date:** the box shows "You're up to date."
    - **Available:** it calls `Updates.show(result)` even when the version is skipped, and the box shows "Version {latest} is available."
    - **Error:** the message.

- [ ] **Step 1: Implement the bar and the box.** Use the existing tokens, `Shell.h` and `Shell.icon('download')`, no inline styles, and stay inside the CSP.
- [ ] **Step 2: Check it in `preview.html?update=1`** with the mock: the bar shows; What's new shows the notes as text; Update now steps through the progress states (mocked); Skip hides it; the Settings box reflects the version and the toggle.
- [ ] **Step 3: Run all tests.** Run `npm test`. Expected: all pass, including `tests/csp.test.js`.
- [ ] **Step 4: Commit.** `feat(updates): update bar, release notes and Settings box`

---

### Task 6: Installer script and build script

**Files:**
- Create: `installer/EditingSuite.iss`, `scripts/build-installer.ps1`
- Modify: `.gitignore` (`dist/`), `scripts/install.ps1`

Prerequisite (ask the user first): `winget install --id JRSoftware.InnoSetup -e`.

**`EditingSuite.iss`:**
- `AppId={{<new GUID, fixed>}`, `AppName=Editing Suite`, `AppVersion` from `/DAppVersion=` (ISCC define), `AppPublisher=Ferdous Utsho`, `PrivilegesRequired=admin`, `CloseApplications=no`, `DisableDirPage=yes`, `DefaultDirName={commonappdata}\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.editingsuite.resolve`, `OutputDir=..\dist`, `OutputBaseFilename=EditingSuite-Setup-{#AppVersion}`, `UninstallDisplayName=Editing Suite for DaVinci Resolve`.
- `[Files]`: `..\plugin\*`, recursive, excluding `ui\dev\*`, `ui\preview.html` and `WorkflowIntegration.node`.
- `[InstallDelete]`: `{app}\*` except the `.node`. This is done in `[Code]` `CurStepChanged(ssInstall)`: delete every file and folder under `{app}` except `WorkflowIntegration.node`, and only when `{app}` is a real folder.
- `[Code]`:
  - `InitializeSetup`: if Resolve's sample `.node` is missing, show "DaVinci Resolve Studio must be installed first." and abort.
  - `CurStepChanged(ssInstall)`: if `{app}` is a reparse point (`FILE_ATTRIBUTE_REPARSE_POINT`), remove the link with `RemoveDir` (never `DelTree`).
  - `CurStepChanged(ssPostInstall)`: copy the `.node` when it's missing or differs, by size and timestamp or by a byte compare. Ignore a failed copy while it's locked.
  - The finish page has a checkbox "Install ffmpeg (needed for previews and conversions)". It's shown only when `ffmpeg.exe` isn't on PATH. When ticked, it runs `winget install --id Gyan.FFmpeg -e` with `ewNoWait` in a visible window.
  - The finish text says "Restart DaVinci Resolve, or close and reopen Workspace › Workflow Integrations › Editing Suite."
  - Uninstall: if `{app}` is a reparse point, remove the link only.

**`build-installer.ps1 [-Version x.y.z]`:**
- Read the version from `plugin/package.json` when it isn't given.
- Find `ISCC.exe` under `Program Files (x86)\Inno Setup 6` or `Program Files\Inno Setup 6`.
- Run `ISCC /DAppVersion=<v> installer\EditingSuite.iss`.
- Write `dist\EditingSuite-Setup-<v>.exe.sha256`, containing `<hex>  EditingSuite-Setup-<v>.exe`.
- Print both paths.

**`install.ps1`:** before making the junction, look up the uninstall registry key for the AppId under `HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\{<GUID>}_is1`. If a real install exists, run its `UninstallString` with `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART` and wait for it.

- [ ] **Step 1: Write the `.iss`, the build script and the `install.ps1` change.**
- [ ] **Step 2: Build.** Run `pwsh -File scripts/build-installer.ps1 -Version 1.0.0`. Expected: `dist\EditingSuite-Setup-1.0.0.exe` and `.sha256` exist.
- [ ] **Step 3: Manual check M1 (with the user, Resolve closed).** Install. The plugin folder becomes a real folder with no `ui\dev`, and the `.node` is present. Resolve opens Editing Suite. Settings shows "Version 1.0.0".
- [ ] **Step 4: Manual check M2 (the junction).** The dev junction was in place before M1; confirm `git status` in the repo is clean after the install, so nothing was written through the link. Then run `scripts/install.ps1`. It uninstalls silently and restores the junction, and Settings shows "Developer install".
- [ ] **Step 5: Commit.** `feat(installer): Inno Setup installer and build script`

---

### Task 7: Release script and docs

**Files:**
- Create: `scripts/release.ps1`
- Modify: `README.md` (Install, Updating, Releasing)

**`release.ps1 -Version x.y.z [-Notes <text>] [-DryRun]`:**
1. Stop when `git status --porcelain` isn't empty, the branch isn't `main`, the version isn't `X.Y.Z`, it isn't greater than the current one, or the tag exists.
2. Write the version into the three version sources.
3. Run `npm test`; stop on failure (and restore the files).
4. Run `scripts/build-installer.ps1 -Version x.y.z`.
5. The notes default to `git log --format='- %s' <lastTag>..HEAD`, written to a temp file and opened in notepad, so the user can edit them before the script continues.
6. With `-DryRun`, stop here and print what would happen.
7. Commit `release: vX.Y.Z` (with the Co-Authored-By line), tag `vX.Y.Z`, then run `git push origin main --follow-tags`.
8. Write `dist\latest.json` = `{ "version": "X.Y.Z", "notes": <notes text>, "publishedAt": <ISO now>, "size": <installer bytes> }`, then run `gh release create vX.Y.Z dist\EditingSuite-Setup-X.Y.Z.exe dist\EditingSuite-Setup-X.Y.Z.exe.sha256 dist\latest.json --title "Editing Suite X.Y.Z" --notes-file <file>`. The update check reads `latest.json` from `releases/latest/download/` (changed after live test: API rate limit, ruling R8).

- [ ] **Step 1: Write the script and the README sections.** Install says to download the setup `.exe` from the Releases page; SmartScreen will say "unknown publisher", so click More info › Run anyway; ffmpeg is offered at the end. Updating covers the bar, Update now and the UAC prompt, then reopening. Releasing covers `release.ps1`.
- [ ] **Step 2: Dry run.** Run `pwsh -File scripts/release.ps1 -Version 1.0.0 -DryRun`. Expected: the tests pass, the installer is built, and the plan is printed. Nothing is committed (`git status` shows only the version files changed, and the script puts them back on DryRun).
- [ ] **Step 3: Commit.** `feat(release): one-command release script and docs`

---

### Task 8: Going public and the first releases (with the user, step by step)

Every action here pushes or publishes. Do each one only after the user says yes in chat.

- [ ] **Step 1: Backups.** Run `git branch backup/pre-email-rewrite` and `git bundle create ..\editing-suite-backup.bundle --all`.
- [ ] **Step 2: Rewrite the emails (headers and file contents).** Supply the old address at run time through an environment variable; never write it into the repo. In Git Bash:
  ```
  export OLD_EMAIL='<old-email>'   # type the real old address here, in the shell only
  export NEW_EMAIL='265918422+ferdousutsho1@users.noreply.github.com'
  git filter-branch --env-filter 'if [ "$GIT_AUTHOR_EMAIL" = "$OLD_EMAIL" ]; then export GIT_AUTHOR_EMAIL="$NEW_EMAIL"; fi; if [ "$GIT_COMMITTER_EMAIL" = "$OLD_EMAIL" ]; then export GIT_COMMITTER_EMAIL="$NEW_EMAIL"; fi' --tree-filter 'git ls-files -z | xargs -0 -r grep -I -l -F -e "$OLD_EMAIL" 2>/dev/null | while IFS= read -r f; do sed -i "s/$(printf %s "$OLD_EMAIL" | sed "s/[.[\*^$]/\\&/g")/<old-email>/g" "$f"; done' -- --all
  ```
  Then run `git config user.email 265918422+ferdousutsho1@users.noreply.github.com`.
- [ ] **Step 3: Verify.** First drop filter-branch's own backup refs: `git for-each-ref --format='%(refname)' refs/original/ | xargs -r -n1 git update-ref -d` (the `backup/pre-email-rewrite` branch also holds the old address, so delete it before the checks and rely on the bundle). Then `git log --all --format='%ae%n%ce' | sort -u` prints only the noreply address. `git rev-list --all | xargs -I{} git grep -l -F "$OLD_EMAIL" {}` prints nothing (no commit's tree still holds the old address). `npm test` passes. Then `unset OLD_EMAIL`, keeping the bundle file. (The bundle still contains the old address; keep it private.)
- [ ] **Step 4: Create the repo and push.** Run `gh repo create ferdousutsho1/editing-suite-for-davinci-resolve --public --description "Editing Suite for DaVinci Resolve" --source . --push`.
- [ ] **Step 5: First release.** Run `pwsh -File scripts/release.ps1 -Version 1.0.0`. Install it (Task 6 M1).
- [ ] **Step 6: The update path.** Release `1.0.1` (any small change, such as the README). In the installed 1.0.0, reopen Editing Suite. The bar shows 1.0.1. Click What's new, then Update now, and accept the UAC prompt. Reopen. Settings shows "Version 1.0.1".
- [ ] **Step 7: Uninstall.** Uninstall from Windows' Apps list. The plugin folder is gone, and `%APPDATA%\EditingSuite` still holds settings, library and secrets. Restore the dev junction with `scripts/install.ps1` if the user wants it.
