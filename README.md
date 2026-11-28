# Editing Suite

A DaVinci Resolve Studio Workflow Integration plugin that hosts a set of small editing tools in one window, with an app rail on the left. It has two apps:

- **Clip Grabber** finds and downloads B-roll from YouTube, lets you watch it in a built-in player, and places exactly the part you choose on the timeline.
- **Library** lists every clip you have downloaded, in any project, so you can find it, tag it and reuse it.

The workflow is marks-first: set In and Out on the timeline to mark a slot, find footage, drag a window of the exact slot length over the source, and place it. With no marks you choose a free In/Out in the player instead.

## Requirements

- DaVinci Resolve **Studio** (Workflow Integrations are a Studio-only feature). Developed against 21.1.
- Windows. Resolve does not load Workflow Integration plugins on Linux, and the plugin is only set up for Windows.
- **ffmpeg** on PATH: `winget install Gyan.FFmpeg`. Restart Resolve afterwards: it reads PATH only when it starts. It is used for conversion, the filmstrip, scene detection and preview proxies.
- **Node.js** on PATH: recommended; some YouTube videos need it (yt-dlp uses it as its JavaScript runtime).
- **yt-dlp**. Nothing to install by hand: the app's setup card downloads it to `%LOCALAPPDATA%\EditingSuite\bin\yt-dlp.exe` after you confirm.

## Install

```powershell
pwsh -File scripts/install.ps1
```

This copies `WorkflowIntegration.node` from Resolve's SamplePlugin into `plugin/` and creates a directory junction from `C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.editingsuite.resolve` to this repo's `plugin/` folder. Restart Resolve, then open **Workspace > Workflow Integrations > Editing Suite**.

Because the plugin folder is a junction, edits to files in `plugin/` show up the next time you reopen the plugin window.

## Use (Clip Grabber)

**Download no longer imports.** Download fetches the file into the library and nothing else. Resolve is touched only when you act in the player: **Place in slot**, **Place at playhead** or **Add to Media Pool**.

1. **Find a video.**
   - **Search.** Type in the search box and press Enter: 20 results per page (thumbnail, title, channel, duration), **Load more** for the next 20, up to 10 pages. **Creative Commons only** runs YouTube's Creative Commons filter (a new search). The length chips (Any, Under 4 min, 4-20 min, Over 20 min) filter the results already loaded; results with no known duration are hidden by a length filter. Click a result to read it.
   - **Paste a link.** Paste into the link field, drag a link (from a browser tab or the address bar) onto the window, or click the "Paste link from clipboard" chip that appears when you copy a video link and focus the window. Press Enter to read the link again instead of using the cached details. Only that one video is fetched; `&list=` is ignored. Any site yt-dlp supports is accepted, but YouTube is the one that is tested.
2. **Pick a quality.** The list shows only the qualities the video really has, one per height, each with fps, codec, an approximate size (`~` when it is an estimate) and **HDR** or **converts** tags where they apply. For example `1080p60 · H.264 · ~182 MB`. The default is your Default quality from Settings (else the nearest lower one, else the highest).
3. **Download.** Downloads run one at a time with percent, speed, ETA and a cancel button on each job. Cancelling deletes the partial files. Closing the window with downloads active asks whether to cancel them; the queue is not saved between sessions.
4. **Player.** When the download you just started finishes, the player replaces the video card, unless you have started typing or moved to another video or clip, in which case a toast offers **Open**. Finished jobs in the queue, tiles in **Recent** (the newest library clips) and Library clips also open in the player. Play, pause, scrub and frame-step; the filmstrip and scene ticks appear along the scrubber when the background analysis finishes (the player works before that). If a file will not play, the player builds a 540p H.264 preview proxy.
5. **Choose the part.**
   - **Slot mode** (the active timeline has both In and Out). A window locked to the slot's length sits on the scrubber. Drag it to choose which part of the source fills the slot; playback loops the window. The slot's timecodes, duration and target track update live if you move the marks. If the clip is shorter than the slot, the window covers the whole clip and a warning shows the shortfall.
   - **Free mode** (no marks, or no timeline open). Set In and Out with the handles or the **I** and **O** keys.
   - Window and handles snap to scene cuts within 8 px. Hold **Alt** while dragging to move freely.
6. **Video or Video + Audio.** The toggle next to the place buttons is remembered, and is the same value as Default import in Settings. There is no audio-only option.
7. **Place.**
   - **Place in slot** (slot mode): puts the chosen part into the timeline In/Out slot, from the In point, filling it exactly (never past Out).
   - **Place at playhead** (free mode): starts at the timeline playhead; the length is your In to Out range.
   - **Add to Media Pool (with In/Out)**: imports the clip into the Media Pool bin (default `YouTube B-Roll`, created if needed) and sets In/Out on the pool clip, ready to drag. It works with no timeline open.
   - Video goes on the lowest video track above V1 that is empty over the range, or on a new track if none is free; audio likewise from A2. Several placements on the same marks stack on V2, V3, V4 and never overwrite each other.
   - If the clip is shorter than the range, what is available is placed and you get a warning.
   - With no project open all three buttons are disabled with the reason; with no timeline open, only Add to Media Pool works.
8. **Placement options** (Settings), applied to the placed clip. A failure in any of them is a warning and never undoes the placement.
   - **Scaling:** Fill (default), Fit or Off. Applied only when the clip's shape differs from the timeline's, so vertical or 4:3 clips cover the frame.
   - **Clip colour:** default Orange. With Video + Audio the audio clip gets it too.
   - **Credit marker:** default Blue, at the clip's first frame on the video item, named with the video title, with the channel and link in its note.
9. **Snapshot at click.** The project, timeline, marks or playhead, and your chosen window or range are read at the moment you click Place and used as they were. If the project or timeline changes between the click and the placement, nothing is placed and a message says so. Placement always targets the project and timeline open at that moment.
10. **Other projects' clips.** A library clip that lives in another project's folder is copied into the current project's folder before import (never over an existing file). The copy is its own library entry.
11. **Moved or deleted files.** A missing file shows as **Missing**, with **Download again**.

The **Save to** row shows the current destination, with **Change** (per-project folder), **Reset**, and a button to reveal the folder in Explorer.

## Keyboard shortcuts

Keys are ignored while a text field has focus, except Esc (and Enter, which only submits that field). Every action is also a button. Press **?** in the player for the same list.

| Key | Action |
|---|---|
| Space | Play / pause |
| J / K / L | Shuttle back / stop / forward (J or L again doubles the speed, up to 4x) |
| I / O | Set In / Out (free mode only) |
| Left / Right | Nudge one frame: the window in slot mode; the focused In or Out handle, else the playhead, in free mode |
| Shift + Left / Right | Nudge one second |
| Enter | Primary place action (Place in slot, or Place at playhead). Ignored in text fields; on a focused button it presses that button |
| Esc | Close the player |
| Ctrl+F or / | Focus search |
| Ctrl+V | Outside a text field, paste a link (needs "Watch the clipboard" on) |
| Alt (while dragging) | Drag the window or handles without snapping |
| ? | Show the shortcut list |

## Library

The **Library** app on the rail lists every clip downloaded in any project, newest first, with no size cap. Version 1's history is imported into it once, on first run.

- Search by title or channel; filter by project, quality and tag.
- Open a clip's drawer to edit its tags, **Open in player** (to place it), **Reveal file**, **Download again** (missing files) or **Delete**.
- Delete removes the file and its analysis folder, after a confirmation that warns other Resolve projects using the file will show it offline.
- The project filter means "downloaded or copied into".
- If `library.json` cannot be read, the app runs on an empty in-memory library and says so, so the real file is never overwritten.

## Settings

Open them with the gear on the rail (also reachable from the Library). Stored in `%APPDATA%\EditingSuite\settings.json`; every control saves on change.

- Default quality: Best available, 2160p, 1440p, 1080p, 720p or 480p (default 1080p).
- Downloads folder, used when Resolve reports no media location (default `Documents\Editing Suite\Downloads`).
- Media Pool bin name (default `YouTube B-Roll`; up to 60 characters, none of `\ / : * ? " < > |`).
- Default import: Video (default) or Video + Audio.
- Scaling: Fill (default), Fit or Off.
- Clip colour: on/off and one of Resolve's 16 clip colours (default on, Orange).
- Credit marker: on/off and one of 16 marker colours (default on, Blue).
- Scene detection: on/off and sensitivity Low / Medium / High (thresholds 0.45 / 0.35 / 0.25; default on, Medium).
- Default tags added to every new download.
- Watch the clipboard (default on).
- Update yt-dlp.

Per-project folders are kept in the same file. The library is in `library.json` beside it.

## Where files are saved

The destination is the first rule that applies:

1. **Per-project override**, set with **Change** on the card. Remembered per project name.
2. **The project's media location** (Project Settings), plus `\<Project Name>\<bin name>\`, for example `C:\Users\you\DaVinci Resolve Media\My Project\YouTube B-Roll\`. Resolve uses the same media location for every project by default, so the project name keeps each project's clips apart.
3. **The global downloads folder from Settings, plus `\<Project Name>\`**, when Resolve reports no media location.

Project and bin names are cleaned up for Windows folder names. With no project open, the folder is called `No Project`.

Files are named `<title> [<videoId>] <height>p.mp4`, cleaned up for Windows. They are cached by video ID and height: a file already in the destination is reused (so an existing file is never overwritten), a file that exists only in another project's folder is copied into this one, and different qualities of the same video sit side by side. Downloads use a temporary `.editingsuite-tmp` folder in the destination, removed when the job ends.

The analysis cache for each clip is `<destination>\.editingsuite-cache\<videoId>-<height>\`, holding `filmstrip.jpg`, `scenes.json` and, if it was needed, `proxy.mp4`. Deleting a library clip deletes its cache folder; clips with no cache (for example from v1) are analysed the first time they are opened.

## Analysis

After a download, the clip is analysed in the background: one clip at a time, at below-normal priority, so it never blocks downloads or Resolve.

- **Filmstrip:** one sprite row of 20 to 120 frames (one per 2 seconds of video), 160 px wide each.
- **Scene cuts:** ffmpeg shot detection at the sensitivity from Settings; cuts closer than 0.5 s to the previous one are ignored. Off when scene detection is off (the filmstrip is still built).
- **Proxy:** a 540p H.264 preview, built only when a file will not play.

## Quality and codecs

- Every height the video really has is listed. **Best** (a Settings choice) means the highest available.
- Letterboxed, 4:3 and vertical videos are sorted by their effective size: a height within roughly -5%/+10% of a standard height (2160, 1440, 1080, 720, 480) counts as that height, so a Shorts link shows 1080p rather than a nonstandard number.
- For each height the order of preference is H.264 + AAC in MP4, then AV1 in MP4, then VP9. Output is always MP4.
- **VP9 gets converted.** If a height only has VP9 (often 1440p and 2160p), it is transcoded to H.265 with NVENC when an NVIDIA encoder works, and to libx264 otherwise. These heights show a **converts** hint because it adds time. The progress shows "Converting".
- Non-AAC audio is converted to AAC.
- **SDR is preferred over HDR.** HDR streams look washed out on an SDR timeline, so at each height an SDR stream wins. If a height only exists in HDR, it is still offered, with an **HDR** tag.

## Known limitations

- Ctrl+V outside a text field needs "Watch the clipboard" turned on in Settings.
- When the player opened by itself after a download, the shortcuts become active once you click the player.
- Library delete removes the file from disk, so other Resolve projects that use it will show the clip offline.
- Analysis runs one clip at a time, in the background; a clip opened right after download may show its filmstrip and cuts a little later.

## Troubleshooting

- **Downloads, searches or probes start failing:** YouTube changes often. Open Settings and click **Update yt-dlp**.
- **"YouTube refused this download":** an HTTP 403 is retried once automatically. If it still fails, update yt-dlp.
- **"YouTube no longer offers that format":** the plugin reads the video again once and picks a format from the fresh list. If that fails too, update yt-dlp.
- **A slow or stuck read:** reading a link gives up after a minute, a search after 30 seconds; installing or updating yt-dlp gives up after two minutes (or 30 seconds without any data).
- **"YouTube wants a sign-in":** age-restricted or bot-checked videos are not supported. There is no cookie or login handling.
- **Setup card shows a missing tool:** install ffmpeg with `winget install Gyan.FFmpeg` and make sure Node.js is on PATH, then restart DaVinci Resolve (it reads PATH only when it starts). yt-dlp runs with `--ignore-config`, so a personal `yt-dlp.conf` does not affect it.
- **A clip will not play in the player:** the player falls back to the 540p proxy; this needs ffmpeg.
- **DevTools:** set the environment variable `EDITING_SUITE_DEV=1` before starting Resolve to open DevTools with the plugin window.

## Verified so far (v2)

Checked in real DaVinci Resolve Studio during this build:

- Fill and Fit scaling both apply (Resolve's `SCALE_FILL` is 3 and `SCALE_FIT` is 2).
- The clip colour and the credit marker apply to placed items.
- Media Pool In/Out marks round-trip.
- Playhead placement is exact on a 29.97 drop-frame timeline.
- Resolve places `floor(source frames x timeline fps / clip fps)` timeline frames, measured over 474 placements. A 120-frame slot on a 29.97 timeline filled exactly with a 30 fps clip.
- Live YouTube search returned 20 results in about 2 seconds, both plain and with Creative Commons only.
- The analysis found a hard cut at 4.0 s on a test clip and built the 20-frame filmstrip.

## To verify in Resolve (v2)

Manual checklist for the v2 flow, not yet run. Tick each item once it has been checked.

- [ ] Marks set: the player shows a slot window of the exact length. Drag it, then **Place in slot** fills In to Out exactly, from the chosen part.
- [ ] **Video + Audio** places the audio on A2 or above.
- [ ] No marks: set a free In/Out, then **Place at playhead** lands at the playhead.
- [ ] **Add to Media Pool**: the pool clip has In/Out set.
- [ ] A vertical Short on a 16:9 timeline is placed filled.
- [ ] A placed clip is Orange, with a Blue marker showing the title, channel and link.
- [ ] Scene ticks appear and the window snaps to them; Alt disables the snapping.
- [ ] Search with Creative Commons on returns results, and a result downloads.
- [ ] Library: open a clip, tag it, delete it, and **Download again** on a missing file.
- [ ] Every keyboard shortcut works.
- [ ] A 23.976 clip on a 24 fps timeline fills exactly.
- [ ] Playhead placement on a 29.97 drop-frame timeline.

### v1 checklist (superseded where v2 changed behaviour)

Items from version 1 that still apply. The one-click Download & Import and "Start at" items were removed; some wording was adjusted for the player.

- [ ] A 2160p option that "converts" (VP9-only video): progress shows "Converting", and the output plays smoothly.
- [ ] A Shorts link: the quality shows 1080p.
- [ ] Place in slot twice on the same marks: the clips land on V2 and V3.
- [ ] Cancel mid-download: no files are left in the destination.
- [ ] Change the folder for the project: the next download goes there, and another project still uses its own default.
- [ ] Open a clip from Recent and place it: no download happens (instant).
- [ ] Drag a link from a browser onto the window: it fills the field and loads the preview; the window does not navigate.
- [ ] An HDR 4K video: 2160p uses an SDR stream when there is one; an HDR-only height shows the **HDR** tag.
- [ ] A title with emoji or CJK characters: the file name, the folder and the import all work.
- [ ] **Video + Audio** with a newly added audio track: the audio lands on the right track at the In point.
- [ ] Polling on a long timeline (about 1000 clips) with marks set: the status line stays responsive and Resolve does not stutter.
- [ ] A 25 fps timeline with a 24 fps source: the placed clip does not run past the Out mark.

## Development

```powershell
npm test
```

Runs Node's built-in test runner over `tests/`. It covers the pure logic (URL and `&t=` parsing, timecode and frame maths across frame rates, track selection, format selection, folder resolution, queue, cache, settings, library, search, analysis, the media protocol, placement and the player's slot/handle/key logic) using a fake Resolve. Resolve behaviour itself is covered by the checklists above.

Layout of `plugin/`:

- `manifest.xml`, `main.js`, `preload.js`: the plugin entry. `main.js` loads `WorkflowIntegration.node`, creates the window and wires the IPC; `preload.js` exposes a narrow API to the sandboxed renderer.
- `core/`: shared main-process code. `resolve-bridge.js` (all Resolve calls), `settings.js`, `library.js`, `media-protocol.js`, `tools.js` (locate and install yt-dlp, ffmpeg, encoder detection), `proc.js`, `paths.js`, `timeline-math.js` (also loaded by the renderer as a script), `ipc-guard.js`.
- `apps/clip-grabber/`: main-side logic for the app: `ipc.js`, `library-ipc.js`, `service.js`, `queue.js`, `placer.js`, `search.js`, `analysis.js`, `ytdlp.js`, `formats.js`, `cache.js`, `url.js`.
- `ui/`: the renderer. `index.html`, `shell.js` and `shell.css` (the rail, settings sheet, confirm dialog and toasts), `tokens.css` (design tokens), `apps/clip-grabber/` and `apps/library/` (the apps' screens), `preview.html` and `dev/mock-suite.js` (browser preview).

### The es-media protocol

The renderer is sandboxed with a strict CSP, so the player cannot load `file:` URLs. Instead the main process registers a private `es-media://` protocol (`core/media-protocol.js`). Library IPC hands the renderer opaque ids (`es-media://file/<32 hex>`), registered only when they are handed out; a raw path never appears in a URL. It serves only the clip video, `filmstrip.jpg` and `proxy.mp4`, with byte ranges so seeking works, and an id stops resolving once its file is deleted. The CSP allows `media-src es-media:` and `img-src es-media:`. The scheme is registered before the app is ready, in `main.js`.

### Dev preview (no Resolve)

Open `plugin/ui/preview.html` in a browser. It runs the real UI against a mock suite (`plugin/ui/dev/mock-suite.js`, never loaded by `main.js`). The player plays a local sample, which is gitignored; make it once with ffmpeg from `plugin/ui/dev`:

```powershell
ffmpeg -f lavfi -i testsrc=size=1280x720:rate=30:duration=6 -f lavfi -i smptebars=size=1280x720:rate=30:duration=6 `
  -f lavfi -i sine=frequency=440:sample_rate=48000:duration=12 `
  -filter_complex "[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]" -map "[v]" -map 2:a `
  -c:v libx264 -crf 28 -g 30 -c:a aac -movflags +faststart sample.mp4
ffmpeg -i sample.mp4 -vf "fps=20/12,scale=160:90,tile=20x1" -frames:v 1 filmstrip.jpg
```

That is a 12 s, 1280x720, 30 fps clip with a cut at 6 s. Query flags (combine with `&`):

| Flag | Effect |
|---|---|
| `?marks=0` | No In/Out on the timeline (free mode); same as `?ctx=nomarks`. `__mock.setMarks(true\|false)` switches it live |
| `?ctx=nomarks\|off\|hang\|slow` | Timeline without marks, Resolve disconnected, no answer, or a stale answer |
| `?setup=1` | yt-dlp missing (setup card); `?setup=ffmpeg` also hides ffmpeg and Node |
| `?lib=down` | Library unavailable (also `?library=unavailable`) |
| `?delete=busy` | Library delete fails as if the file were in use |
| `?place=<reason>` | Place answers `{ok: false, reason}`; `?place=throw` rejects |
| `?short=<sec>` | A slot placement reports it ran out that many seconds early |
| `?analysis=queued\|failed` | Analysis stays queued or fails |
| `?media=broken` | The video fails to load, so the player asks for the proxy |
| `?filmstrip=canvas` | A drawn filmstrip instead of `dev/filmstrip.jpg` |
| `?hdr=0` | 2160p is not HDR-only |
| `?reset=1` | Forget the settings saved in localStorage |

Any search query returns 26 results over two pages; a query containing `fail` fails and `nothing` finds nothing.

### Data and cache locations

- `%APPDATA%\EditingSuite\settings.json` and `library.json` (a corrupt file is kept as `.bak`).
- `%LOCALAPPDATA%\EditingSuite\bin\` for the yt-dlp the app installs.
- `<destination>\.editingsuite-cache\<videoId>-<height>\` for each clip's analysis, and `<destination>\.editingsuite-tmp` for in-progress downloads.

### Adding a suite app

1. Put the main-side code in `plugin/apps/<name>/` and register its IPC channels from `main.js`, as `registerClipGrabberIpc` does.
2. Put the UI in `plugin/ui/apps/<name>/`, add its scripts and stylesheet to `plugin/ui/index.html` (and `preview.html`), and expose any new calls through `preload.js`.
3. In the app's script, call `Shell.registerApp({ id, name, icon, mount(el, suite) { ...; return unmount; }, settings(el, suite) { ...; return cleanup; } })`. `icon` is a name from the shell's icon set, and `settings` is optional. The shell adds the app to the rail and handles switching and the settings sheet.

## Note on rights and credits

Downloading from YouTube may go against YouTube's terms of service, depending on the video and how it is used. To help check credits and licensing before delivery, the source URL is saved in each imported clip's **Comments** metadata in the Media Pool, and the credit marker carries the title, channel and link on the timeline.
