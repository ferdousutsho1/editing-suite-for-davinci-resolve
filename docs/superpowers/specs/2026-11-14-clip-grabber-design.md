# Clip Grabber — design (Editing Suite, app #1)

Date: 2026-11-14 · Status: approved 2026-11-14

## Intent

You're building an editing suite of small tools for DaVinci Resolve Studio. The first tool is **Clip Grabber**. You paste a YouTube link, choose a quality, and get the clip downloaded and, with one click, imported into Resolve. It is for pulling **B-roll** into an edit quickly without leaving Resolve.

The UI should be simple but beautiful. The shell around it should be ready to hold the later suite apps.

## Goals

1. Paste a link and see a preview: thumbnail, title, channel, duration and the qualities that are available.
2. Choose the quality. The last choice is remembered.
3. Downloads go to a default folder tied to the current Resolve project. The folder can be changed per project or globally.
4. One click downloads the clip and imports it:
   - **If the active timeline has In and Out marks:** the full video is imported to the media pool, but only the marked length goes onto the timeline. It is placed at the In point, and the source starts at the **offset**. The offset comes from `&t=` in the link, or from a "Start at" field, and defaults to 0:00. Because the media pool holds the full clip, the user can slip it in Resolve afterwards. *(Decided: option B.)*
   - **If there are no In/Out marks:** the clip is imported to the media pool only.
5. The UI shows live what Import will do, for example `Timeline In/Out 01:02:10:00 → 01:02:15:00 · 5s · will place on V2`, so the result is never a surprise.
6. Downloads show progress and can be cancelled. A long download never freezes Resolve.

## Non-goals (v1)

- Downloading only a section of a video. The full video is always downloaded (decision B).
- Playlists and channel downloads. A `&list=` in a link is ignored and only that one video is downloaded.
- Linux. Resolve doesn't support Workflow Integration plugins there.
- The free edition of Resolve. Workflow Integration plugins are a Studio feature.
- An installer for other people. v1 is for your machine; packaging comes later.
- Any DRM circumvention, cookies or login for private or members-only videos.

## Anti-goals (failure even if it "works")

- An import that silently puts the clip somewhere unexpected, such as over existing clips on V1 or at the wrong time.
- A downloaded file that Resolve can't play smoothly, such as VP9/WebM. Resolve's support for VP9/WebM is unreliable.
- A UI that looks like a default form or a debug panel.
- Resolve becoming unresponsive while a download runs.

## Constraints (verified on this machine)

- **Resolve:** DaVinci Resolve Studio 21.1 on Windows 11, with an NVIDIA GPU.
- **Plugin folder:** `C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\`. It's writable without admin, and it already holds two third-party plugins.
- **Plugin model:** an Electron app. Resolve provides Electron 36. `main.js` loads `WorkflowIntegration.node` in the main process. The renderer is sandboxed with context isolation, and talks to the main process through `preload.js` and `ipcMain.handle`, following Blackmagic's `SamplePromisePlugin`. The async `InitializePromise` / `GetResolvePromise` API is used so Resolve isn't blocked.
- **Plugin window:** the plugin opens from *Workspace → Workflow Integrations* in its own floating window, not a docked panel. Since 20.2.3 the window is persisted across restarts.
- **Tools on the machine:**
  - ffmpeg 8.1.1 is on PATH (installed with winget).
  - Node is on PATH.
  - Python 3.10/3.14 are installed but not needed.
  - yt-dlp is **not installed**.
- **yt-dlp needs a JavaScript runtime for YouTube.** System Node can serve (`--js-runtimes node`).
- **Scripting API calls used:**
  - `Timeline.GetMarkInOut()` returns `{video:{in,out}, audio:{in,out}}` as record frames relative to the timeline start.
  - `MediaPool.AppendToTimeline([{mediaPoolItem, startFrame, endFrame, mediaType, trackIndex, recordFrame}])` places a clip.
  - `MediaPool.ImportMedia`.
  - `Project.GetSetting('projectMediaLocation')`.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **✔ 1** | **Resolve Workflow Integration plugin** (Electron, HTML/CSS UI) | Lets us build any UI we want, lives inside Resolve, and later suite apps become tabs. It's Studio-only and opens as a floating window. **Chosen**: it's the only one that delivers both the beautiful UI and the in-Resolve feel, and you have Studio. |
| 2 | Python script with Resolve's UIManager | Works in free Resolve, but the UI is plain Qt widgets that are hard to style, and progress during downloads is clunky. That works against the "beautiful" goal. |
| 3 | Standalone desktop app talking to Resolve externally | Full UI freedom and can download with Resolve closed, but it's a separate app, needs external scripting enabled, and doesn't feel integrated. |

## Design

### Shape

```
com.editingsuite.resolve/          ← one plugin = the whole suite
  manifest.xml                     (Name: "Editing Suite")
  main.js                          window, IPC, app registry
  preload.js                       contextBridge: narrow, typed API
  WorkflowIntegration.node         copied from Resolve's SamplePlugin
  core/                            shared: settings, resolve bridge, tool manager
  apps/clip-grabber/               main-side logic + renderer UI
  ui/                              shell (left rail of app icons), design tokens
```

- **One plugin, many apps.** The suite is a single plugin with a left icon rail. Clip Grabber is the first app on it, and later apps are added as new folders in `apps/` without touching the shell.
- **Process split.**
  - The **main process** handles everything with side effects: running yt-dlp, the filesystem, Resolve API calls and settings.
  - The **renderer** handles only the UI.
  - The **preload** exposes a small API: `grabber.probe(url)`, `grabber.download(job)`, `grabber.cancel(id)`, `resolve.getContext()`, `resolve.import(job)`, `settings.get/set`, plus events for progress.

### Tool management (yt-dlp)

- On first run, a setup card checks for yt-dlp, ffmpeg and a JS runtime.
  - **yt-dlp:** if it's missing, it is downloaded to `%LOCALAPPDATA%\EditingSuite\bin\yt-dlp.exe` after you confirm. The download comes from the official GitHub release.
  - **ffmpeg:** found on PATH. If it's missing, the card links to install instructions.
  - **JS runtime:** system Node, passed to yt-dlp as its JavaScript runtime.
- An "Update yt-dlp" button runs `yt-dlp -U`, because YouTube breaks old versions often. When a probe fails in a way that looks like an outdated version, the error suggests updating.

### Flow

1. **Paste.** When the window gains focus and the clipboard holds a video URL, a "Paste link" chip appears. You can also paste into the field. The link is probed with `yt-dlp -J`, which gives the title, channel, duration, thumbnail and formats.
2. **Preview card.** Shows the thumbnail, title, channel and duration, plus:
   - a quality selector listing only the heights that are actually available
   - the "Start at" field, pre-filled from `&t=`
   - the destination folder
3. **Buttons:**
   - **Download** saves the file only.
   - **Download & Import** (primary) does the one-click flow.
4. **Progress.** Shows percentage, speed and ETA, with a cancel button. Several links can be queued; downloads run one at a time.
5. **Snapshot when you click.** At the moment you click **Download & Import**, the job records its target: the timeline's unique ID and name, the In/Out frames and the offset. Moving the marks while a download runs doesn't change a job that's already queued.
6. **Import** (main process, after the download finishes):
   1. Import the file into the media pool bin `YouTube B-Roll`, creating the bin if needed. The source URL is written into the clip's Comments metadata.
   2. Place the clip using the snapshot.
      - **If the snapshot has both In and Out:**
        - The timeline duration is Out − In.
        - Source start = offset × clip fps. Source end = start + duration converted to clip frames.
        - The track is chosen **at placement time**: the lowest video track above V1 that's empty across [In, Out]. If no such track exists, a new video track is added. Because each job checks again, several queued jobs on the same marks stack on V2, V3, V4 instead of overwriting each other.
        - It's placed with `AppendToTimeline` at `recordFrame` = timeline start frame + In.
        - Video only by default. A "Bring audio" toggle in Settings adds the audio too.
      - **If the current timeline isn't the snapshot's timeline** (you switched timelines during the download): the clip goes to the media pool only. A toast shows a **"Place on ‹timeline›"** button that does the placement after you switch back. The plugin never switches timelines for you.
      - **If the snapshot has no In/Out:** the clip is added to the media pool only, and a toast says so.
   3. **If the clip is shorter than offset + duration:** place what's available and warn ("Clip ran out 1.2s early").
7. **Closing the window with downloads active** asks "2 downloads in progress — cancel and close?". The queue isn't saved to disk in v1. Partial files are deleted when a download is cancelled.
8. **History and cache.** History is a list of past grabs: thumbnail, title, quality, file path and date. Clicking one re-imports it without downloading again. Files are cached by **video ID + height**:
   - **If the file is already in the current destination folder:** it's used as is.
   - **If it exists only in another project's folder:** it's **copied** into the current folder, which is a fast local copy. This way each project's media stays in its own folder.
   - **Different qualities of the same video** sit side by side, because the height is part of the filename.

### Quality and file format

- **Quality options:** Best, 2160p, 1440p, 1080p (default), 720p and 480p. Every height the video actually has is enabled. "Best" means the highest height available.
- **Codec at each height, in order of preference:**
  1. **H.264** (avc1) + AAC in MP4. YouTube usually offers this up to 1080p.
  2. **AV1** in MP4. Your RTX 5060 Ti decodes AV1 in hardware, and Resolve 21 supports it, so it plays smoothly.
  3. **VP9 only:** transcode with ffmpeg to H.265 using NVENC, falling back to libx264. Heights that need this show a small **"converts"** hint in the selector, because it adds time.
- **Never keep VP9/WebM** in the output.
- **Filename:** `<title> [<videoId>] <height>p.mp4`, sanitized for Windows.

### Download location

The destination is decided in this order. The first one that applies wins:

1. **Your per-project override**, set with "Change" on the card. It's remembered for that project.
2. **The project's `projectMediaLocation`**, if it's set, plus `\YouTube B-Roll\`. This is the "project directory" default.
3. **The global root from Settings, plus `\<Project Name>\`.** The global root defaults to `Documents\Editing Suite\Downloads`.

There's a "Reveal folder" button.

### Settings

Stored in `%APPDATA%\EditingSuite\settings.json`:
- default quality
- default root folder
- per-project folders
- "Bring audio to timeline"
- target bin name
- auto-detect clipboard on/off
- history

### Visual direction (to be confirmed with a mockup before UI build)

- Dark, quiet, and close to Resolve's own UI, so it doesn't clash: near-black surfaces, one accent colour, and a compact type scale using Inter or the system UI font.
- One focused card at a time. Motion is limited to small transitions on the progress and toasts.
- Rough layout:

```
┌──┬───────────────────────────────────────────────┐
│▣ │  Clip Grabber                      ⚙          │
│  │  ┌─────────────────────────────────────────┐  │
│  │  │ https://youtu.be/…            [Paste]   │  │
│  │  └─────────────────────────────────────────┘  │
│  │  ┌──────────┐ Drone over Lisbon at dusk       │
│  │  │  thumb   │ Some Channel · 4:12             │
│  │  └──────────┘ Quality [1080p ▾] Start [0:45]  │
│  │  Save to  …\YouTube B-Roll      [Change]      │
│  │  ● Timeline In/Out 5s → will place on V2      │
│  │      [ Download ]   [ Download & Import ]     │
│  │  ── Recent ─────────────────────────────────  │
│  │  ▫ clip  ▫ clip  ▫ clip                       │
└──┴───────────────────────────────────────────────┘
```

### Dev and install

- The source lives in this folder (`G:\Projects\Davinci Resolve Editing Suite`) as a git repo.
- `scripts/install.ps1` creates a directory junction from the plugin folder to `plugin/` in this repo. Changing a file and then reopening the plugin window picks up the change.
- **Tests:** Node's built-in test runner covers the pure logic: URL and `&t=` parsing, timecode and offset parsing, frame maths across mixed frame rates, track selection, format selection and folder resolution. Resolve calls go through a small bridge module so this logic can be tested with a fake Resolve. A manual test checklist covers the Resolve behaviour itself.

## Calls I made (please check)

1. The suite is **one plugin with a left rail**, not one plugin per app.
2. The **plugin name** is "Editing Suite" and the ID is `com.editingsuite.resolve`. These are easy to rename.
3. **No In/Out → media pool only**, not "place at the playhead".
4. **Timeline placement is video-only by default**, on the first free track above V1, with a new track if needed.
5. The **media pool bin** is "YouTube B-Roll", and the source URL is stored in the clip's Comments.
6. The **default folder** is the project media location, with a fallback to `Documents\Editing Suite\Downloads\<Project>`.
7. **1080p H.264 is the default quality.** VP9 is avoided, and the file is transcoded if VP9 is unavoidable.
8. **Any site yt-dlp supports is accepted**, such as Vimeo or Instagram, but YouTube is the one tested.
9. **yt-dlp is installed per user** in `%LOCALAPPDATA%`, with an in-app update button.
10. **The import target is captured when you click.** If you switch timelines during the download, the clip goes to the media pool and you get a one-click "Place on ‹timeline›" button.
11. **Closing the window with downloads running** asks you first, then cancels them. The queue isn't kept between sessions.
12. **The file cache is keyed by video + quality.** A file in another project's folder is copied, not shared.
13. **Codec fallback:** H.264, then AV1, then a VP9 transcode. Heights that need a transcode are marked "converts".
14. **Folder precedence:** per-project override, then project media location, then global root + project name.

## Left to the builder

- Exact IPC names, module layout inside `core/` and `apps/`, and CSS structure.
- The exact yt-dlp format-selector strings and progress parsing (`--progress-template` / `--newline`).
- Handling details of `GetMarkInOut()` when only one of In or Out is set (treated as unset).
- Mixed-fps maths details, verified against a 24p timeline with a 30/60p source.

## Note on use

Downloading from YouTube may go against YouTube's terms of service, depending on the video and how it's used. The tool records each clip's source URL so that credits and licensing can be checked before delivery.
