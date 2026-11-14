# Editing Suite

A DaVinci Resolve Studio Workflow Integration plugin that hosts a set of small editing tools in one window, with an app rail on the left. The first app is **Clip Grabber**: paste a YouTube link, pick a quality, and the clip is downloaded and imported into Resolve. If the timeline has In/Out marks, the clip is placed on the timeline over that range.

## Requirements

- DaVinci Resolve **Studio** (Workflow Integrations are a Studio-only feature). Developed against 21.1.
- Windows. Resolve does not load Workflow Integration plugins on Linux, and v1 is only set up for Windows.
- **ffmpeg** on PATH: `winget install Gyan.FFmpeg`. Restart Resolve afterwards: it reads PATH only when it starts.
- **Node.js** on PATH: recommended; some YouTube videos need it (yt-dlp uses it as its JavaScript runtime).
- **yt-dlp**. Nothing to install by hand: the app's setup card downloads it to `%LOCALAPPDATA%\EditingSuite\bin\yt-dlp.exe` after you confirm.

## Install

```powershell
pwsh -File scripts/install.ps1
```

This copies `WorkflowIntegration.node` from Resolve's SamplePlugin into `plugin/` and creates a directory junction from `C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.editingsuite.resolve` to this repo's `plugin/` folder. Restart Resolve, then open **Workspace > Workflow Integrations > Editing Suite**.

Because the plugin folder is a junction, edits to files in `plugin/` show up the next time you reopen the plugin window.

## Use

1. **Paste a link.** Paste into the field, drag a link (from a browser tab or the address bar) onto the window, or click the "Paste link from clipboard" chip that appears when you copy a video link and focus the window. Press Enter to read the link again instead of using the cached details. Only that one video is fetched; `&list=` is ignored. Any site yt-dlp supports is accepted, but YouTube is the one that is tested.
2. **Check the preview.** You get the thumbnail, title, channel and duration, a **Quality** menu with only the qualities the video really has (Best, 2160p, 1440p, 1080p, 720p, 480p), and where the file will be saved.
3. **Start at.** The clip's source offset, in the form `1:23` or `0:45`. It is pre-filled from `&t=` in the link (for example `youtu.be/...?t=45` fills in `0:45`) and defaults to `0:00`. It only affects where the clip starts on the timeline, not what is downloaded.
4. **Pick a button.**
   - **Download** saves the file only. Nothing goes into Resolve.
   - **Download & Import** (primary) is the only button that touches Resolve: it downloads, imports into the Media Pool bin (default `YouTube B-Roll`, created if needed), and places the clip when the timeline has marks.
5. **In/Out behaviour.**
   - With both In and Out set on the active timeline, the whole video goes into the Media Pool but only the marked length goes on the timeline. It lands at the In point, and the source starts at the **Start at** offset. Since the full clip is in the Media Pool, you can slip it afterwards.
   - It goes on the lowest video track above V1 that is empty across the In/Out range, or on a new track if none is free. Several queued imports on the same marks stack on V2, V3, V4 and never overwrite each other. Video only, unless **Bring audio to the timeline** is on in Settings.
   - With no marks (or only one of In/Out set), the clip goes to the Media Pool only, and a toast says so.
   - If the clip is shorter than the offset plus the range, what is available is placed and you get a warning.
6. **Status line.** Above the buttons, a line shows what Import will do right now, for example `Timeline In/Out 01:02:10:00 → 01:02:15:00 · 5.0s · will place on V2`, or `No In/Out marks — will add to the Media Pool only`, or that Resolve is not connected (downloads still work).
7. **Snapshot at click.** When you click Download & Import, the job records the timeline, its In/Out and the offset. Moving the marks while the download runs does not change a job already queued.
8. **Queue and cancel.** Downloads run one at a time, with percent, speed and ETA, and a cancel button on each job. Cancelling deletes the partial files. Closing the window with downloads active asks whether to cancel them; the queue is not saved between sessions.
9. **Recent.** Past grabs are listed with thumbnail, title and quality. Click one to import it again without downloading. Right-click to show the file.
10. **Place on ‹timeline›.** If you switch timelines while a download runs, the clip goes to the Media Pool only and a toast offers **Place on ‹timeline›**. Switch back and click it. The plugin never switches timelines for you.
11. **Switched projects.** If you open another project while a download runs, nothing is imported into the wrong project. The file is saved, the row reads "Saved — open ‹project› to import", and **Import into ‹project›** imports it once that project is open again.
12. **Moved or deleted files.** If a Recent item's file is gone, the row says so and offers **Download again**.

The **Save to** row shows the current destination, with **Change** (per-project folder), **Reset**, and a button to reveal the folder in Explorer.

## Settings

Stored in `%APPDATA%\EditingSuite\settings.json`. Open them with the gear on the rail.

- Default quality (default 1080p).
- Downloads folder, used when Resolve reports no media location (default `Documents\Editing Suite\Downloads`).
- Media Pool bin name (default `YouTube B-Roll`).
- Bring audio to the timeline (default off).
- Watch the clipboard (default on).
- Update yt-dlp.

History and per-project folders are kept in the same file.

## Where files are saved

The destination is the first rule that applies:

1. **Per-project override**, set with **Change** on the card. Remembered per project name.
2. **The project's media location** (Project Settings), plus `\<Project Name>\<bin name>\`, for example `C:\Users\you\DaVinci Resolve Media\My Project\YouTube B-Roll\`. Resolve uses the same media location for every project by default, so the project name keeps each project's clips apart.
3. **The global downloads folder from Settings, plus `\<Project Name>\`**, when Resolve reports no media location.

Project and bin names are cleaned up for Windows folder names. With no project open, the folder is called `No Project`.

Files are named `<title> [<videoId>] <height>p.mp4`, cleaned up for Windows. They are cached by video ID and height: a file already in the destination is reused (even one not in history, so an existing file is never overwritten), a file that exists only in another project's folder is copied into this one, and different qualities of the same video sit side by side. Downloads use a temporary `.editingsuite-tmp` folder in the destination, removed when the job ends.

## Quality and codecs

- Every height the video really has is enabled. **Best** means the highest available.
- Letterboxed, 4:3 and vertical videos are sorted by their effective size: a height within roughly -5%/+10% of a standard height (2160, 1440, 1080, 720, 480) counts as that height, so a Shorts link shows 1080p rather than a nonstandard number.
- For each height the order of preference is H.264 + AAC in MP4, then AV1 in MP4, then VP9. Output is always MP4.
- **VP9 gets converted.** If a height only has VP9 (often 1440p and 2160p), it is transcoded to H.265 with NVENC when an NVIDIA encoder works, and to libx264 otherwise. These heights show a **converts** hint because it adds time. The progress shows "Converting".
- Non-AAC audio is converted to AAC.
- **SDR is preferred over HDR.** HDR streams look washed out on an SDR timeline, so at each height an SDR stream wins. If a height only exists in HDR, it is still offered, with an **HDR** tag.

## Troubleshooting

- **Downloads or probes start failing:** YouTube changes often. Open Settings and click **Update yt-dlp**.
- **"YouTube refused this download":** an HTTP 403 is retried once automatically. If it still fails, update yt-dlp.
- **"YouTube no longer offers that format":** the plugin reads the video again once and picks a format from the fresh list. If that fails too, update yt-dlp.
- **A slow or stuck read:** reading a link gives up after a minute; installing or updating yt-dlp gives up after two minutes (or 30 seconds without any data).
- **"YouTube wants a sign-in":** age-restricted or bot-checked videos are not supported. There is no cookie or login handling.
- **Setup card shows a missing tool:** install ffmpeg with `winget install Gyan.FFmpeg` and make sure Node.js is on PATH, then restart DaVinci Resolve (it reads PATH only when it starts). yt-dlp runs with `--ignore-config`, so a personal `yt-dlp.conf` does not affect it.
- **DevTools:** set the environment variable `EDITING_SUITE_DEV=1` before starting Resolve to open DevTools with the plugin window.
- **UI work without Resolve:** open `plugin/ui/preview.html` in a browser. It runs the real UI against a mock suite (`plugin/ui/dev/mock-suite.js`).

## Verified so far

- The plugin loads in Resolve Studio 21.1 and connects (Workspace > Workflow Integrations > Editing Suite).
- A real download of Big Buck Bunny at 720p produced H.264 + AAC MP4 (`scripts/smoke-download.js`).
- Against real Resolve with a timeline starting at 01:00:00:00: timeline marks are relative to the timeline start, `recordFrame = start + In` lands exactly at the In point, the AppendToTimeline end frame is exclusive, and a 5 s In/Out at 24 fps filled with 120 frames.

## To verify in Resolve

Manual checklist, not yet run. Tick each item once it has been checked.

- [ ] A `youtu.be` link with `?t=45`: "Start at" pre-fills `0:45`.
- [ ] 1080p, In/Out = 5s on a 24p timeline: the clip on V2 is exactly 5s, and the source starts at 0:45.
- [ ] A 2160p option that "converts" (VP9-only video): progress shows "Converting", and the output plays smoothly.
- [ ] A Shorts link: the quality shows 1080p.
- [ ] No marks: the clip is in the media pool only, with a toast.
- [ ] Two queued imports on the same marks: they land on V2 and V3.
- [ ] Cancel mid-download: no files are left in the destination.
- [ ] Change the folder for the project: the next download goes there, and another project still uses its own default.
- [ ] Re-import from Recent: no download (instant).
- [ ] Drag a link from a browser onto the window: it fills the field and loads the preview; the window does not navigate.
- [ ] An HDR 4K video: 2160p uses an SDR stream when there is one; an HDR-only height shows the **HDR** tag.
- [ ] Switch projects mid-download (Download & Import): nothing is imported into the other project; the row offers **Import into ‹project›**, which only works once that project is open again.
- [ ] A title with emoji or CJK characters: the file name, the folder and the import all work.
- [ ] **Bring audio to the timeline** on, with a newly added audio track: the audio lands on the right track at the In point.
- [ ] Polling on a long timeline (about 1000 clips) with marks set: the status line stays responsive and Resolve does not stutter.
- [ ] A 25 fps timeline with a 24 fps source: the placed clip does not run past the Out mark.

## Development

```powershell
npm test
```

Runs Node's built-in test runner over `tests/`. It covers the pure logic (URL and `&t=` parsing, timecode and offset parsing, frame maths across frame rates, track selection, format selection, folder resolution, queue, cache, settings) using a fake Resolve. Resolve behaviour itself is covered by the manual checklist above.

Layout of `plugin/`:

- `manifest.xml`, `main.js`, `preload.js`: the plugin entry. `main.js` loads `WorkflowIntegration.node`, creates the window and wires the IPC; `preload.js` exposes a narrow API to the sandboxed renderer.
- `core/`: shared main-process code. `resolve-bridge.js` (all Resolve calls), `settings.js`, `tools.js` (locate and install yt-dlp, ffmpeg, encoder detection), `proc.js`, `paths.js`, `timeline-math.js`.
- `apps/clip-grabber/`: main-side logic for the app: `ipc.js`, `service.js`, `queue.js`, `ytdlp.js`, `formats.js`, `cache.js`, `url.js`.
- `ui/`: the renderer. `index.html`, `shell.js` and `shell.css` (the rail, settings sheet and toasts), `tokens.css` (design tokens), `apps/clip-grabber/` (the app's screens), `preview.html` and `dev/mock-suite.js` (browser preview).

### Adding a suite app

1. Put the main-side code in `plugin/apps/<name>/` and register its IPC channels from `main.js`, as `registerClipGrabberIpc` does.
2. Put the UI in `plugin/ui/apps/<name>/`, add its scripts and stylesheet to `plugin/ui/index.html` (and `preview.html`), and expose any new calls through `preload.js`.
3. In the app's script, call `Shell.registerApp({ id, name, icon, mount(el, suite) { ...; return unmount; }, settings(el, suite) { ...; return cleanup; } })`. `icon` is a name from the shell's icon set, and `settings` is optional. The shell adds the app to the rail and handles switching and the settings sheet.

## Note on rights and credits

Downloading from YouTube may go against YouTube's terms of service, depending on the video and how it is used. To help check credits and licensing before delivery, the source URL is saved in each imported clip's **Comments** metadata in the Media Pool.
