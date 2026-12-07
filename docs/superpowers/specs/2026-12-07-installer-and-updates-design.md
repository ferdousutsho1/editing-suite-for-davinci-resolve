# Editing Suite: Windows installer and in-app updates (design)

Date: 2026-12-07. Status: awaiting the user's approval.

## Intent

Editing Suite (Clip Grabber + Open Shelf) is installed today by a developer script
(`scripts/install.ps1`) that links Resolve's plugin folder to this repo. The user wants a
real **v1** that installs on any Windows PC from a setup `.exe`, and that **updates itself
over the internet**: a **Check for updates** button, and an announcement on startup when a
newer version is out. Updates are published through **GitHub**, from a **public** repo (the
user is fine with the code being public).

Audience (assumed, not confirmed): the user's own machines and possibly other editors they
share it with. So: no developer tools needed to install, plain-language messages, and an
unsigned installer for v1 (SmartScreen shows "unknown publisher"; the user clicks through).

## Goals

- One `EditingSuite-Setup-<version>.exe` that installs the plugin for every user of the PC,
  with an uninstaller in Windows' Apps list.
- In the app: current version shown, a **Check for updates** button, a startup notice when
  a newer release exists, and **Update now**, which downloads and runs the new installer.
- A one-command release script for the developer: bump the version, test, build the
  installer, tag, push, and publish a GitHub release with the installer attached.
- Starting the version line at **1.0.0**.

## Non-goals

- Code signing (v1 is unsigned).
- Installing ffmpeg or Node silently, or bundling them (see Prerequisites).
- Delta or background updates; rollback to an older version from inside the app.
- macOS or Linux.
- Auto-updating yt-dlp (it already has its own "Update yt-dlp" button).

## Anti-goals (would make it a failure even if it "works")

- Shipping Blackmagic's `WorkflowIntegration.node` inside the installer or the repo.
- An update that leaves a half-replaced plugin, or one that closes DaVinci Resolve on its
  own (losing unsaved work).
- Running a downloaded file that did not come from this repo's release, or whose contents
  were changed in transit.
- Losing user data on update or uninstall: settings, library, secrets (API keys, the
  Freesound login) and downloaded media must survive.
- Nagging: the startup notice must not come back for a version the user chose to skip.

## Constraints and facts

- Plugin folder: `%ProgramData%\Blackmagic Design\DaVinci Resolve\Support\Workflow
  Integration Plugins\com.editingsuite.resolve\`. Writing there needs admin rights, so the
  installer asks for elevation (UAC) on install and on every update.
- `WorkflowIntegration.node` comes from Resolve's own install:
  `%ProgramData%\Blackmagic Design\DaVinci Resolve\Support\Developer\Workflow Integrations\Examples\SamplePlugin\WorkflowIntegration.node`.
  The installer copies it from there at install time. If it is missing (Resolve not
  installed, or a version without the sample), the installer stops with a clear message.
- That `.node` file is locked while Resolve has the plugin loaded. On update, the installer
  leaves an existing copy alone, so it never needs to replace a locked file.
- JS/HTML/CSS files are not locked while the plugin runs. New code loads when the Editing
  Suite window is closed and reopened (the same thing the user has done after every fix).
- User data lives outside the plugin folder (`%APPDATA%`/`%LOCALAPPDATA%` EditingSuite
  folders, `settings.json`, `library.json`, secrets via safeStorage). The installer never
  touches those, and the uninstaller leaves them.
- The developer machine has the plugin folder as a **junction** to this repo. The installer
  must detect a junction and remove only the link (never its target) before installing real
  files, so running the installer on the dev machine never writes into the repo.
- The plugin has no npm runtime dependencies. Network calls in the main process use
  Electron's `net.fetch` (as `apps/open-shelf/http.js` does).
- The version is in `plugin/manifest.xml` and `plugin/package.json` (both `0.1.0` now), plus
  the root `package.json`. The release script keeps all three in step.
- GitHub: the user is logged in to `gh` as `ferdousutsho1` with `repo` scope. There is no
  remote yet; the repo will be created as public on first release (see Going public).

## Approaches considered

1. **Download and run the new installer (picked by the user).** The app checks GitHub's
   latest release, and **Update now** downloads `EditingSuite-Setup-x.y.z.exe` and runs it.
   One install path for both install and update. Cost: a UAC prompt per update.
2. Download a zip and replace files in place, with the plugin folder made writable for the
   user at install. No UAC on updates, but much more code, a risk of a half-applied update,
   and a looser-permission folder under ProgramData.
3. Notify only, linking to the release page. Least code, but not "update by clicking".

## Design

### Installer (Inno Setup 6)

- Script: `installer/EditingSuite.iss`. Built with `ISCC.exe` (Inno Setup 6, installed on
  the developer machine through winget, with the user's OK).
- Output: `dist/EditingSuite-Setup-<version>.exe` (`dist/` is gitignored).
- `PrivilegesRequired=admin`. Fixed `AppId` GUID so updates replace the same install.
- `CloseApplications=no` and no `RestartApplications`: the installer never closes Resolve.
- Files: everything under `plugin/` except `ui/dev/`, `ui/preview.html` and
  `WorkflowIntegration.node`. Tests, docs and scripts are not shipped.
- Steps:
  1. Check that Resolve's sample `WorkflowIntegration.node` exists; if not, stop with
     "DaVinci Resolve Studio must be installed first."
  2. If the plugin folder is a junction or symlink, remove the link only.
  3. Copy the plugin files (replacing older ones; files no longer in the new version are
     removed, so the folder matches the release exactly, except the `.node`).
  4. Copy `WorkflowIntegration.node` from Resolve when the plugin folder has none, or when
     Resolve's copy differs and the file isn't locked. If it is locked (Resolve open), keep
     the old one; the next install or update with Resolve closed refreshes it. *(Builder's
     call, from the review.)*
- Wizard pages: welcome, then install, then finish. The finish page reminds the user to
  restart Resolve, or to close and reopen the Editing Suite window if Resolve is open, and
  checks for ffmpeg (see Prerequisites).
- Silent mode for updates: `/SILENT /SUPPRESSMSGBOXES /NORESTART` shows only a progress
  window. The UAC prompt still appears.
- Uninstaller: removes the plugin folder (including the copied `.node`); keeps user data.
  If the folder is a junction, it removes the link only and never anything through it.

### Developer install vs. real install *(builder's call, from the review)*

- When the plugin folder is a junction (the dev install), the app shows "Developer install"
  instead of the version. Update checks and **Update now** are off.
- `scripts/install.ps1`: if a real install is registered, it runs that uninstaller silently
  first, then makes the junction. So the two never sit on top of each other.
- The installer's "remove files no longer in the release" step runs only on a real folder,
  never through a link (step 2 already removed any link).

### Prerequisites

- **ffmpeg**: the finish page checks PATH. If ffmpeg is missing, it shows a checked box
  "Install ffmpeg (needed for previews and conversions)". When ticked, it runs
  `winget install --id Gyan.FFmpeg -e` in a visible console window after the install.
  Without winget it shows the command to run instead.
- **Node.js** stays optional, as today, with a line on the finish page. The app's existing
  setup card keeps reporting missing tools.

### Update check (main process)

- New module `plugin/core/updates.js`, with `net.fetch` injected for tests.
- Source: `GET https://github.com/<owner>/<repo>/releases/latest/download/latest.json`, a
  release download, which is not held to the API's 60-an-hour limit per IP (changed after live
  test: API rate limit). `latest.json` is `{ version, notes, publishedAt, size }`; every field is
  untrusted (version must parse, size a positive integer, notes clipped to 20000). A 404 (no
  release, or none with `latest.json`) reads "No releases have been published yet." The owner
  and repo are a constant in one place (`plugin/core/release-info.js`).
- The current version is read from `plugin/package.json`.
- The tag `vX.Y.Z` is compared as semver numbers. Pre-releases and drafts are ignored (the
  `latest` endpoint already skips them).
- Result: `{ status: 'up-to-date' | 'available' | 'error', current, latest, notes, publishedAt, asset }`.
  `asset` is the `.exe` whose name matches `EditingSuite-Setup-<latest>.exe`, with its
  download URL, size and SHA-256.
- Integrity: the release script also uploads `EditingSuite-Setup-<version>.exe.sha256`.
  The installer, checksum and release-page links are built from the version
  (`releases/download/v<version>/<name>`, `releases/tag/v<version>`), never read from
  `latest.json` (changed after live test: API rate limit). The updater fetches the checksum and
  checks the downloaded file against it. As well, the download
  URL must be https on `github.com`, or on GitHub's asset hosts (`*.githubusercontent.com`,
  which covers `objects.` and `release-assets.`), redirects included.
- Rate limits and offline: any failure is `status: 'error'` with a plain message. The
  startup check fails silently; a manual check shows the message.
- Startup: at most once per 24 hours (`settings.updates.lastCheckedAt`), and only when
  `settings.updates.checkOnStartup` is on (default on).

### Download and install (main process)

- **Update now**: download the asset to
  `%TEMP%\EditingSuite\updates\EditingSuite-Setup-<v>.exe`, with progress events to the UI.
  Then verify the size and SHA-256 (a mismatch deletes the file and reports an error).
- Run it elevated with the silent flags. A plain spawn can't start an admin-only exe, so
  this uses a Windows "run as administrator" launch (`ShellExecute` with the `runas` verb,
  through PowerShell `Start-Process -Verb RunAs`).
- If the user declines UAC, the UI says "Update cancelled" and nothing changes.
- The launch waits for the installer to exit (`Start-Process -Verb RunAs -Wait -PassThru`
  gives its exit code). Meanwhile, the bar says "Installing… keep this window open".
  - On exit code 0, it says "Updated to X.Y.Z. Close and reopen Editing Suite to use it."
  - Otherwise, it says "The update didn't finish" and the old version keeps working.
  - Telling the user not to reopen early avoids a half-replaced plugin. *(Builder's call,
    from the review.)*
- The downloaded installer is deleted on the next startup when it is older than the
  installed version.

### UI

- **Startup notice** (shell-wide, shown in any app): a slim bar at the top of the window,
  "Editing Suite 1.2.0 is available.", with **What's new**, **Update now** and **Skip this
  version**, plus a close (×) that hides it for this session. **What's new** opens a sheet
  with the release notes (plain text; markdown shown as text, not rendered HTML) and a link
  to the release page, opened in the user's browser.
- **Skip this version** stores `settings.updates.skippedVersion`. A later version shows
  again.
- **Settings › General › Updates** box (like the yt-dlp box): "Version 1.0.0", a **Check for
  updates** button, and a "Check for updates on startup" toggle. A manual check that finds
  an update shows the same notice (even for a skipped version), and "You're up to date"
  otherwise.
- During download: the bar shows progress and a Cancel button.

```
┌───────────────────────────────────────────────────────────────────────────┐
│ ⬆ Editing Suite 1.2.0 is available.   What's new   [Update now]   Skip  × │
└───────────────────────────────────────────────────────────────────────────┘
```

### Settings additions

```
updates: { checkOnStartup: true, lastCheckedAt: 0, skippedVersion: '' }
```

The renderer may change `checkOnStartup` and `skippedVersion`; `lastCheckedAt` is
main-only. Validators follow `settings-validators.js`.

### IPC (through the existing guard)

`updates:check({manual})`, `updates:download()`, `updates:cancel()`, `updates:install()`,
and the event `updates:progress`. `preload.js` exposes these as `suite.updates.*`. The
release notes and URLs come from GitHub and are treated as untrusted text: they are shown
with `textContent`, and links are opened only when they are https on github.com.

### Release script (developer)

`scripts/release.ps1 -Version 1.1.0 [-Notes "..."]`:

1. Refuse to run with uncommitted changes, or off `main`.
2. Set the version in `plugin/manifest.xml`, `plugin/package.json` and `package.json`.
3. Run `npm test`; stop on failure.
4. Build with ISCC, then write the `.sha256`.
5. Commit "release: vX.Y.Z", tag `vX.Y.Z`, then push `main` and the tag.
6. Write `latest.json` (`version`, `notes`, `publishedAt`, the installer's `size` in bytes), then
   run `gh release create vX.Y.Z <exe> <sha256> latest.json --title "Editing Suite X.Y.Z" --notes ...`.
   The update check reads `latest.json` from the latest release (changed after live test: API
   rate limit).
   The notes default to the commit subjects since the previous tag, opened for editing first.

### Going public (first release only, once)

- Repo: **`ferdousutsho1/editing-suite-for-davinci-resolve`** (public). Its description is
  "Editing Suite for DaVinci Resolve". The user chose the name. `release-info.js` holds
  this owner and repo.
- Before the first push, the history is rewritten so every commit's author and committer
  email is the GitHub private address `265918422+ferdousutsho1@users.noreply.github.com`
  instead of the personal Gmail address. The user decided this.
  - The rewrite uses `git filter-branch --env-filter` (no extra tools), after a backup
    branch and a `git bundle` backup.
  - It is checked with `git log --format='%ae %ce' | sort -u`, which must show only the
    noreply address. Names and the content of each commit stay the same.
  - `git config user.email` in this repo is set to the noreply address too, so new commits
    match.
- Then `gh repo create ferdousutsho1/editing-suite-for-davinci-resolve --public --source . --push`.

### Docs

The README gets "Install" (download the setup exe from Releases), "Updating" and
"Releasing (developer)" sections. `scripts/install.ps1` stays as the developer install.

## Testing

- Unit tests (`node --test`) for `updates.js`:
  - version compare and tag parsing;
  - asset picking;
  - checksum mismatch;
  - URL host checks;
  - the 24 h and skipped-version rules;
  - error mapping (offline, 403 rate limit, 404 no releases);
  - settings validators.
- The release script gets a `-DryRun` flag that does everything except commit, push and
  publish.
- By hand on this machine, with the user:
  - build the installer and install over the junction (the junction is removed and the
    repo is untouched);
  - open the plugin in Resolve;
  - publish a 1.0.0 and then a 1.0.1 release;
  - see the startup notice and update with UAC;
  - reopen and confirm 1.0.1;
  - uninstall, and confirm user data is kept.
  - After testing, the dev junction can be restored with `scripts/install.ps1`.

## Left to the builder

- The exact Inno Setup `[Code]` for the junction check, the `.node` copy and the ffmpeg
  checkbox.
- How the progress bar and the notice look, within the existing tokens and shell styles.
- How the elevated launch is wired (PowerShell `Start-Process -Verb RunAs` or an
  equivalent), as long as a declined UAC is reported as "cancelled".
