# Editing Suite

A DaVinci Resolve Studio Workflow Integration plugin that hosts a set of small editing tools in one window, with an app rail on the left. It has three apps:

- **Clip Grabber** finds and downloads B-roll from YouTube, lets you watch it in a built-in player, and places exactly the part you choose on the timeline.
- **Open Shelf** searches free stock sources for music, sound effects, videos, images, GIFs and stickers, shows the licence of every result, and places the file on the timeline like Clip Grabber does.
- **Library** lists every clip you have downloaded with either app, in any project, so you can find it, tag it and reuse it.
- **Project Music** lists the audio files in the open Resolve project and finds their key and tempo. Music saved with Open Shelf gets both on its own, shown in the player and the Library (with a key filter). They are estimates: the percentage is how likely the key is right. Nothing is changed in the project.

The workflow is marks-first: set In and Out on the timeline to mark a slot, find footage, drag a window of the exact slot length over the source, and place it. With no marks you choose a free In/Out in the player instead.

## Requirements

- DaVinci Resolve **Studio** (Workflow Integrations are a Studio-only feature). Developed against 21.1.
- Windows. Resolve does not load Workflow Integration plugins on Linux, and the plugin is only set up for Windows.
- **ffmpeg** on PATH: `winget install Gyan.FFmpeg`. Restart Resolve afterwards: it reads PATH only when it starts. It is used for conversion, the filmstrip, scene detection and preview proxies.
- **Node.js** on PATH: recommended; some YouTube videos need it (yt-dlp uses it as its JavaScript runtime).
- **yt-dlp**. Nothing to install by hand: the app's setup card downloads it to `%LOCALAPPDATA%\EditingSuite\bin\yt-dlp.exe` after you confirm.

## Install

1. Download `EditingSuite-Setup-<version>.exe` from the [Releases page](https://github.com/ferdousutsho1/editing-suite-for-davinci-resolve/releases/latest).
2. Run it. Windows SmartScreen will say "unknown publisher" because the installer is not code-signed: click **More info**, then **Run anyway**.
3. At the end the installer offers to install **ffmpeg** (winget) for you. Restart Resolve afterwards.
4. In Resolve open **Workspace > Workflow Integrations > Editing Suite**.

The installer copies the plugin to `C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.editingsuite.resolve` and takes `WorkflowIntegration.node` from Resolve's own SamplePlugin. It never closes Resolve and never touches your data in `%APPDATA%\EditingSuite` or `%LOCALAPPDATA%\EditingSuite`.

## Updating

The plugin checks for a newer release at most once a day when it starts (you can turn this off in Settings) and has a **Check for updates** button. The check reads `latest.json` from the latest GitHub release, not GitHub's API, so it is not subject to the API rate limit. When a newer version exists, a bar appears with the release notes, **Update now** and **Skip this version**.

**Update now** downloads the installer, verifies its size and checksum, and runs it. Windows shows a UAC prompt because the plugin folder is under `C:\ProgramData`. When the installer finishes, close and reopen the plugin window (or restart Resolve) to load the new version.

If you installed with `scripts/install.ps1` (the developer install below), the plugin shows **Developer install** and never checks for or applies updates.

## Developer install

```powershell
pwsh -File scripts/install.ps1
```

This copies `WorkflowIntegration.node` from Resolve's SamplePlugin into `plugin/` and creates a directory junction from `C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\com.editingsuite.resolve` to this repo's `plugin/` folder. Restart Resolve, then open **Workspace > Workflow Integrations > Editing Suite**.

Because the plugin folder is a junction, edits to files in `plugin/` show up the next time you reopen the plugin window.

## Releasing

Needs Inno Setup 6 (`winget install --id JRSoftware.InnoSetup -e`), the GitHub CLI (`gh`, signed in), an `origin` remote, a clean working tree and the `main` branch.

```powershell
pwsh -File scripts/release.ps1 -Version 1.0.0
```

The script checks the version (`X.Y.Z`, greater than the current one, tag not taken), writes it into `plugin/manifest.xml`, `plugin/package.json` and `package.json`, runs `npm test`, builds `dist\EditingSuite-Setup-1.0.0.exe` and its `.sha256`, and opens the release notes (commits since the last tag; the last 20 commits for the first release) in notepad for editing. Then it commits `release: v1.0.0`, tags `v1.0.0`, pushes with `git push origin main v1.0.0` (an annotated tag), and runs `gh release create` with the installer, the checksum and `latest.json`.

- `-DryRun` does everything up to the build and writes `dist\latest.json`, prints the plan, restores the version files, and commits, tags, pushes and publishes nothing.
- Before committing anything, the script shows the final notes and asks you to type `release` to publish; `-Yes` skips that prompt for unattended runs.
- Always release with the script: a release published by hand without `latest.json` shows as "No releases have been published yet." in the app.
- `-NoEdit` skips notepad. `-Notes "text"` replaces the generated notes.
- `pwsh -File scripts/build-installer.ps1 -Version x.y.z` builds just the installer.

## Use (Clip Grabber)

**Download no longer imports.** Download fetches the file into the library and nothing else. Resolve is touched only when you act in the player: **Place in slot**, **Place at playhead** or **Add to Media Pool**.

1. **Find a video.**
   - **Search.** Type in the search box and press Enter: 20 results per page (thumbnail, title, channel, duration), **Load more** for the next 20, up to 10 pages. **Creative Commons only** runs YouTube's Creative Commons filter (a new search). The length chips (Any, Under 4 min, 4-20 min, Over 20 min) filter the results already loaded; results with no known duration are hidden by a length filter. Click a result to read it.
   - **Paste a link.** Paste into the link field, drag a link (from a browser tab or the address bar) onto the window, or click the "Paste link from clipboard" chip that appears when you copy a video link and focus the window. Press Enter to read the link again instead of using the cached details. Only that one video is fetched; `&list=` is ignored. Any site yt-dlp supports is accepted, but YouTube is the one that is tested.
2. **Pick a quality.** The list shows only the qualities the video really has, one per height, each with fps, codec, an approximate size (`~` when it is an estimate) and **HDR** or **converts** tags where they apply. For example `1080p60 · H.264 · ~182 MB`. The default is your Default quality from Settings (else the nearest lower one, else the highest).
3. **Download.** Downloads run one at a time with percent, speed, ETA and a cancel button on each job. Cancelling deletes the partial files. Closing the window with downloads active asks whether to cancel them; the queue is not saved between sessions.
4. **Player.** When the download you just started finishes, the player replaces the video card, unless you have started typing or moved to another video or clip, in which case a toast offers **Open**. Finished jobs in the queue, tiles in **Recent** (the newest library clips) and Library clips also open in the player. Play, pause, scrub, frame-step (**◀ 1f** / **1f ▶**) and shuttle (**J ◀◀** / **K ■** / **L ▶▶**), with buttons under the scrubber or the keys; the filmstrip and scene ticks appear along the scrubber when the background analysis finishes (the player works before that). If a file will not play, the player builds a 540p H.264 preview proxy.
5. **Choose the part.**
   - **Slot mode** (the active timeline has both In and Out). A window locked to the slot's length sits on the scrubber. Drag it to choose which part of the source fills the slot; playback loops the window. The slot's timecodes, duration and target track update live if you move the marks. If the clip is shorter than the slot, the window covers the whole clip and a note shows the shortfall. If the two frame rates can't fill the slot exactly (for example a 24 fps clip in a 104-frame slot on a 30 fps timeline places 103 frames), the slot box says so before you place.
   - The window is counted the way Resolve will place it: with Resolve's own frame rate and frame count for the clip once it has been imported, before that with the real rate and length of the video stream (read by the background analysis), and only as a last resort with the rate YouTube reports, which is often rounded (30 for a 29.97 stream).
   - Switching from free to slot mode (marks set in Resolve) starts the window at the current playhead.
   - **Free mode** (no marks, or no timeline open). Set In and Out with the handles, the **Set In** / **Set Out** buttons or the **I** and **O** keys.
   - Window and handles snap to scene cuts within 8 px. Hold **Alt** while dragging to move freely.
6. **Video or Video + Audio.** The toggle next to the place buttons is remembered, and is the same value as Default import in Settings. There is no audio-only option.
7. **Place.**
   - **Place in slot** (slot mode): puts the chosen part into the timeline In/Out slot, from the In point, never past Out. It fills the slot exactly whenever the frame rates allow it; when they don't (Resolve places `floor(source frames x timeline fps / clip fps)` frames, so some lengths can't be reached), it places the nearest shorter length and warns: "Placed 103 of 104 frames — these frame rates can't fill this slot exactly".
   - **Place at playhead** (free mode): starts at the timeline playhead; the length is your In to Out range.
   - **Add to Media Pool (with In/Out)**: imports the clip into the Media Pool bin `Editing Suite › Clip Grabber` (created if needed) and sets In/Out on the pool clip, ready to drag. It works with no timeline open.
   - Video goes on the lowest video track above V1 that is empty over the range, or on a new track if none is free; audio likewise from A2. Several placements on the same marks stack on V2, V3, V4 and never overwrite each other.
   - If the clip is shorter than the range, what is available is placed and you get a warning in frames ("Clip ran out 3 frames early"), or in seconds from one second on.
   - With no project open all three buttons are disabled with the reason; with no timeline open, only Add to Media Pool works.
8. **Placement options** (Settings), applied to the placed clip. A failure in any of them is a warning and never undoes the placement.
   - **Scaling:** Fill (default), Fit or Off. Applied only when the clip's shape differs from the timeline's, so vertical or 4:3 clips cover the frame.
   - **Clip colour:** default Orange. With Video + Audio the audio clip gets it too.
   - **Credit marker:** default Blue, at the clip's first frame on the video item, named with the video title, with the channel and link in its note.
9. **Snapshot at click.** The project, timeline, marks or playhead, and your chosen window or range are read at the moment you click Place and used as they were. If the project or timeline changes between the click and the placement, nothing is placed and a message says so. Placement always targets the project and timeline open at that moment.
   - The player sends what it showed with every Place, and the placement is refused when Resolve has moved on since its last check, for example when you set In/Out in Resolve and click straight back to Place:
     - **MODE_CHANGED**: marks were set or cleared, so the player is in the wrong mode. "The timeline marks changed — the player has switched mode. Check it and place again."
     - **MARKS_CHANGED**: In or Out moved. "The timeline In/Out changed — check the window and place again."
     - **TIMELINE_CHANGED**: another timeline is open.
   - In each case the player re-reads Resolve at once and shows the new state. While the player is open it checks Resolve every 1.5 s while the window has focus, and every 3 s while it is visible but not focused (you are working in Resolve).
   - **PLAYHEAD_UNREADABLE**: a timeline is open but its playhead position can't be read; click in the timeline and try again.
10. **Other projects' clips.** A library clip that lives in another project's folder is copied into the current project's folder before import (through a `.part` file, never over an existing file). The copy is its own library entry, and Recent shows it straight away.
11. **Moved or deleted files.** A missing file shows as **Missing**, with **Download again**. When that download finishes into the same path it is the same library entry again; into another folder or at another height, the new entry takes the missing one's tags and the missing entry is removed.

The **Save to** row shows the current destination, with **Change** (per-project folder), **Reset**, and a button to reveal the folder in Explorer.

## Keyboard shortcuts

Keys are ignored while a text field has focus, except Esc (Enter there only submits that field and never places). Every action is also a button: frame step and shuttle are under the scrubber in both modes. Press **?** in the player for the same list.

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
| Ctrl+V | Outside a text field, paste a link into the link field (works whatever the "Watch the clipboard" setting; that setting only controls the paste chip) |
| Alt (while dragging) | Drag the window or handles without snapping |
| ? | Show the shortcut list |

## Bins

Everything the suite imports goes under one top-level Media Pool bin, created on first use:

```
Editing Suite
├─ Clip Grabber
└─ Open Shelf
   ├─ Music
   ├─ SFX
   ├─ Videos
   ├─ Images
   ├─ GIFs
   └─ Stickers
```

**The one-time old-bin move.** In a project that still has the old `YouTube B-Roll` bin (the name saved in Settings), Clip Grabber asks once whether to move its clips into `Editing Suite › Clip Grabber`. Nothing moves without a yes, and a project where you say **Not now** keeps the question. Declining for good means it isn't asked again. If the check can't read the bin, it retries once and then gives up.

## Open Shelf

Open Shelf searches free sources, shows each result with a **licence badge**, and downloads and places the file the same way Clip Grabber does: mark a slot on the timeline, choose the part, place it.

1. **Pick a category** (Music, SFX, Videos, Images, GIFs, Stickers), type a query and press Enter. Source chips narrow the search to one source, and the Licence filter limits results by badge. A source with no key is greyed out with "Add a key in Settings". Results carry duration (audio and video), a hover preview where the source offers one, and the source name.
2. **Open a result** for its renditions, the licence summary and the credit line it needs, then **Download** with the Project/Global toggle.
3. **Players.** Videos, images, GIFs and stickers use Clip Grabber's player (slot mode, free mode, drag window, shortcuts); an image shows as a still with a duration field. Music and SFX use an audio player with a waveform and the same window and In/Out handles, **Fade in** and **Fade out** (real Resolve fades you can edit later) and a **Loop** toggle (off by default). A speaker button and slider set the **preview volume**. They appear on the Music and SFX search tabs, the result page and the audio player, and they share one level that is remembered. It only changes how loud previews play here, never a clip's level in Resolve.
4. **Placement.** The same three buttons as Clip Grabber: **Place in slot**, **Place at playhead**, **Add to Media Pool**.
5. **Paste a link.** A direct file link from any site not covered; pick the licence by hand (CC0, CC-BY, CC-BY-SA, CC-BY-NC, Pixabay, Pexels, Other) and enter a credit line.
6. **Browse sites.** A browser panel for the sites with no usable API (below). While you browse, it can capture a file you find, recording the page URL, title, creator (when shown) and the site's licence.

### Sources and keys

Each key is free, entered in **Settings › Sources**, and stored encrypted on the machine (Electron `safeStorage`, never plain text in `settings.json`). Each source has an on/off switch, a **Get a free key** link and a **Test** button.

| Source | Categories | Key |
|---|---|---|
| [Pexels](https://www.pexels.com/api/) | Videos, Images | Free key |
| [Pixabay](https://pixabay.com/api/docs/) | Videos, Images | Free key |
| [Freesound](https://freesound.org/apiv2/apply) | SFX, Music | Client id and secret. Previews work without a login; full-quality originals need a one-time Freesound login (OAuth2) from the Sources page |
| [Jamendo](https://devportal.jamendo.com) | Music | Free client id |
| [GIPHY](https://developers.giphy.com) | GIFs, Stickers | Free key; "Powered by GIPHY" is shown on its results |
| [Openverse](https://openverse.org) | Images, Music, GIFs | None. An optional key raises its rate limit |
| [Wikimedia Commons](https://commons.wikimedia.org) | Videos, Images, GIFs, Music, SFX | None |
| [NASA Image and Video Library](https://images.nasa.gov) | Videos, Images, SFX | None |
| [Internet Archive](https://archive.org) (Prelinger, Musopen) | Videos, Music | None |
| [ccMixter](https://ccmixter.org) | Music | None |

**Browse sites** panel (no API, so you search on the site itself): Pixabay Music, SFX and GIFs; Tenor (its API was shut down on 2026-06-30); LottieFiles (no public search API).

### Licences

Every result and every library item has a badge:

| Badge | Meaning |
|---|---|
| **No credit needed** | CC0, public domain, Pexels, Pixabay, NASA |
| **Credit required** | CC-BY, CC-BY-SA and similar |
| **Non-commercial** (red) | CC BY-NC, no-derivatives and unclear licences, and always GIPHY and Tenor |

A Settings option hides non-commercial results (off by default).

On import the licence and credit line are written to the clip's **Comments**. When placed, the clip gets a marker at its first frame named with the title, its note holding `Licence · Creator · Source URL · Credit line`: **red** for non-commercial, **yellow** when credit is required, otherwise your Clip Grabber marker colour. **Red and yellow markers can't be switched off.** Items that need credit are listed, deduplicated, in the **Credits** panel (with **Copy all**) and in `credits.txt` in the project folder.

Clip Grabber records the YouTube licence ("Standard YouTube" or Creative Commons) the same way and adds it to its credit marker note and Comments. Older library entries show **Unknown** until downloaded again; Clip Grabber's marker colours and rules are unchanged.

### Duration rules

| Kind | No timeline In/Out | Timeline In/Out set |
|---|---|---|
| Image | 5 s (changeable in Settings) | Exactly the marked range |
| Video, GIF, sticker | Source length, or the In/Out set in the player | Exactly the marked range from the chosen point. If the clip runs out it repeats from its start until the range is full; each repeat is its own timeline clip and the last is trimmed |
| Music, SFX | Source length, or the player In/Out; fades applied | Exactly the marked range from the chosen start, fades applied. If the sound is shorter: **Loop off** ends early (the fade-out lands at its real end, with a note of how much is empty); **Loop on** repeats it, with the fade-in on the first piece and the fade-out on the last |

### Tracks, scaling and colours

- **Videos and images:** the first free video track from V2 up, as Clip Grabber does. Fill / Fit / Off from Settings, applied only when the shape differs.
- **GIFs and stickers:** the first video track free across the whole range and higher than every track with a clip in it, so they sit on top (a new track is added if needed). They are placed at their own size, centred (Crop scaling), so a small overlay is never blown up. Non-transparent GIFs follow the video rule.
- **Music and SFX:** the first free audio track from A2 up, for the whole range.
- **Clip colours** per category, changeable in Settings: Clip Grabber Orange, Music Teal, SFX Blue, Videos Purple, Images Lime, GIFs and Stickers Pink.
- **Converted on download:** GIFs become video with their own timing; Lottie animations become transparent ProRes 4444.

### Known limitations (Open Shelf)

- **Lottie renderer:** Lottie downloads are converted to transparent ProRes 4444 by lottie-web 5.12.2 (`plugin/vendor/lottie_light.min.js`, MIT, licence in `plugin/vendor/LICENSE-lottie-web.md`; its file matches cdnjs's published SHA-512). The renderer runs in a hidden window and hasn't been tried in a live build yet.
- **Animated WebP can't be converted** (ffmpeg 8.1.1), so GIPHY uses its GIF version.
- **Tenor** is browser-panel only after its API shutdown on 2026-06-30. **LottieFiles** has no public search API, so it is browser-panel only too.
- **Internet Archive** has no hover preview, and Prelinger films usually show "Licence unclear" (red).
- **Openverse** returns no SFX results (the API itself has none); SFX comes from Wikimedia, NASA and Freesound.
- **ccMixter** is queried with `f=js`. Its `f=json` format repeats every result in a huge `X-JSON` response header, which broke both Node's and Electron's fetch, and crashed the plugin when a title held a character like ’.
- **Keyed sources and the browser panel are not smoke-tested automatically.** `node scripts/smoke-sources.js "<query>"` checks the keyless ones: Openverse, Wikimedia, NASA, Internet Archive and ccMixter.
- A 23.976 fps timeline couldn't be created by script for testing; the loop maths was verified on 24 fps.

## Library

The **Library** app on the rail lists every clip downloaded with either app, in any project, newest first, with no size cap. Version 1's history is imported into it once, on first run.

- Search by title or channel; filter by **Type** (B-roll, Music, SFX, Video, Image, GIF, Sticker), **Licence**, project, quality, length (Any length, Under 4 min, 4-20 min, Over 20 min: the same buckets as Search; clips with an unknown duration show only under Any length) and tag.
- Open a clip's drawer to edit its tags, **Open in player** (to place it), **Reveal file**, **Download again** (missing files) or **Delete**.
- Delete removes the file and its analysis folder, after a confirmation that warns other Resolve projects using the file will show it offline. Any analysis still running for that clip is stopped first, so ffmpeg does not hold the file open.
- The project filter means "downloaded or copied into".
- If `library.json` cannot be read, the app runs on an empty in-memory library and says so, so the real file is never overwritten.

## Settings

Open them with the gear on the rail (also reachable from the Library). It is one suite-wide sheet with sections for Clip Grabber and Open Shelf (including **Sources**, below). Stored in `%APPDATA%\EditingSuite\settings.json`; every control saves on change. The old Media Pool bin name setting is retired: the bin tree is fixed.

- Default quality: Best available, 2160p, 1440p, 1080p, 720p or 480p (default 1080p).
- Downloads folder, used when Resolve reports no media location (default `Documents\Editing Suite\Downloads`).
- Save to: Project (default) or Global, and the Global folder root (default `Documents\Editing Suite\Shared`). Shared by both apps; the toggle next to each Download button picks per download.
- Default import: Video (default) or Video + Audio.
- Scaling: Fill (default), Fit or Off.
- Clip colour: on/off and one of Resolve's 16 clip colours (default on, Orange).
- Credit marker: on/off and one of 16 marker colours (default on, Blue).
- Scene detection: on/off and sensitivity Low / Medium / High (thresholds 0.45 / 0.35 / 0.25; default on, Medium).
- Tags: the suggestion list (add, rename, remove) and the default tag per category (Clip Grabber `B-roll`, Music `BGM`, SFX `SFX`, Videos `Stock Video`, Images `Stock Image`, GIFs `GIF`, Stickers `Sticker`). Tags are also written to the clip's Keywords in Resolve; the suite only ever removes keywords it wrote itself.
- Watch the clipboard (default on): shows the "Paste link from clipboard" chip when you focus the window with a video link copied. Ctrl+V works either way.
- Update yt-dlp.

Per-project folders are kept in the same file. The library is in `library.json` beside it.

## Where files are saved

Every download goes to **Project** or **Global**, chosen by the toggle next to Download (its default is in Settings). Folders on disk mirror the Media Pool bins.

**Project.** The *project base* is the first rule that applies:

1. **Per-project override**, set with **Change** on the card, used as the base as it is. Remembered per project name.
2. **The project's media location** (Project Settings), plus `\<Project Name>`, for example `C:\Users\you\DaVinci Resolve Media\My Project`. Resolve uses the same media location for every project by default, so the project name keeps each project's clips apart.
3. **The global downloads folder from Settings, plus `\<Project Name>`**, when Resolve reports no media location.

Clip Grabber saves to `<base>\Clip Grabber\`, Open Shelf to `<base>\Open Shelf\<Category>\` (Music, SFX, Videos, Images, GIFs, Stickers), and `credits.txt` sits in `<base>`.

**Global.** The same layout under the Global folder root (default `Documents\Editing Suite\Shared`). Global files are not copied into a project when placed: they are used from the shared folder, because reuse is the point of it.

Files downloaded before Open Shelf stay where they are and the library still finds them.

Project and folder names are cleaned up for Windows. With no project open, the folder is called `No Project`.

Clip Grabber files are named `<title> [<videoId>] <height>p.mp4`, cleaned up for Windows. They are cached by video ID and height: a file already in the destination is reused (so an existing file is never overwritten), a file that exists only in another project's folder is copied into this one (Project downloads only), and different qualities of the same video sit side by side. Downloads use a temporary `.editingsuite-tmp` folder in the destination, removed when the job ends.

The analysis cache for each clip is `<destination>\.editingsuite-cache\<videoId>-<height>\`, holding `filmstrip.jpg`, `scenes.json` and, if it was needed, `proxy.mp4`. Deleting a library clip deletes its cache folder; clips with no cache (for example from v1) are analysed the first time they are opened.

## Analysis

After a download, the clip is analysed in the background: one clip at a time, at below-normal priority, with two decoder threads. Downloads and Resolve keep running alongside it, though a long clip's analysis still uses some CPU while it runs. A preview proxy you are waiting for goes ahead of queued analysis. Closing the plugin stops any running ffmpeg.

- **Filmstrip:** one sprite row of 20 to 120 frames (one per 2 seconds of video), 160 px wide each.
- **Scene cuts:** ffmpeg shot detection at the sensitivity from Settings, on a 320 px wide copy of the picture (cheaper, same cuts); cuts closer than 0.5 s to the previous one are ignored. Off when scene detection is off (the filmstrip is still built).
- **Frame rate and length:** the video stream's real frame rate (exact for 23.976 / 29.97 / 59.94) and its frame count, stored in `scenes.json` for the player.
- **Proxy:** a 540p H.264 preview, built only when a file will not play.

## Quality and codecs

- Every height the video really has is listed. **Best** (a Settings choice) means the highest available.
- Letterboxed, 4:3 and vertical videos are sorted by their effective size: a height within roughly -5%/+10% of a standard height (2160, 1440, 1080, 720, 480) counts as that height, so a Shorts link shows 1080p rather than a nonstandard number.
- For each height the order of preference is H.264 + AAC in MP4, then AV1 in MP4, then VP9. Output is always MP4.
- **VP9 gets converted.** If a height only has VP9 (often 1440p and 2160p), it is transcoded to H.265 with NVENC when an NVIDIA encoder works, and to libx264 otherwise. These heights show a **converts** hint because it adds time. The progress shows "Converting".
- Non-AAC audio is converted to AAC.
- **SDR is preferred over HDR.** HDR streams look washed out on an SDR timeline, so at each height an SDR stream wins. If a height only exists in HDR, it is still offered, with an **HDR** tag.

## Known limitations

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

## Verified so far

From version 1, still true:

- The plugin loads in Resolve Studio 21.1 and connects (Workspace > Workflow Integrations > Editing Suite).
- A real download of Big Buck Bunny at 720p produced an H.264 + AAC MP4 (`scripts/smoke-download.js`).
- Timeline marks are relative to the timeline start and both ends are inclusive (Out - In + 1 frames); `recordFrame = start + In` lands exactly at the In point; the AppendToTimeline end frame is exclusive.
- On a timeline starting at 01:00:00:00, a 5 s In/Out at 24 fps filled with 120 frames.

Checked in real DaVinci Resolve Studio during the v2 build:

- Fill and Fit scaling both apply (Resolve's `SCALE_FILL` is 3 and `SCALE_FIT` is 2).
- The clip colour and the credit marker apply to placed items.
- Media Pool In/Out marks round-trip.
- Playhead placement is exact on a 29.97 drop-frame timeline.
- Resolve places `floor(source frames x timeline fps / clip fps)` timeline frames, measured over 474 placements (timelines 29.97 / 23.976 / 24). A 120-frame slot on a 29.97 timeline filled exactly with a 30 fps clip. The rule is extrapolated to 25, 59.94 and 60 fps timelines; see the checklist.
- Live YouTube search returned 20 results in about 2 seconds, both plain and with Creative Commons only.
- The analysis found a hard cut at 4.0 s on a test clip and built the 20-frame filmstrip. Re-checked after the cheaper scene pass (320 px, two threads): an 8 s 29.97 fps clip with a cut at 4 s gives a cut at 4.004 s (frame 120), a rate of exactly 30000/1001 and 240 frames.

Checked in real DaVinci Resolve Studio 21.1 during the Open Shelf build (2026-11-29 and 2026-12-06; details in `docs/superpowers/notes/2026-11-29-open-shelf-resolve-facts.md`):

- Nested Media Pool bins (`Editing Suite › Open Shelf › SFX`) can be created, and `MoveClips` moves clips between bins.
- `SetMetadata('Keywords', ...)` round-trips verbatim: write with `, ` and split on commas.
- A still ignores `startFrame`/`endFrame` on append (default 5 s); the length is set with Media Pool marks (`SetMarkInOut`) before the append, then cleared. The placed length follows the same floor rule as video.
- Audio-only append to a chosen track works; its range is in source frames at the clip's reported rate (the project rate), with the same floor rule.
- A loop of pieces at mismatched rates (30 fps clip, 24 fps timeline, 150-frame slot) lands as 48/48/48/6 frames, contiguous and ending at the slot's end. One `AppendToTimeline` call with all pieces leaves no gaps or overlaps.
- `SetFades` / `GetFades` work on audio and video items, in timeline frames.
- `SCALE_CROP` is 1 and shows a 400x400 clip at native size, centred.
- ProRes 4444 with alpha imports with straight alpha and composites over lower tracks with no extra settings.
- Lottie imports natively but reports no frame rate or length, and a range append on it is the likely cause of a Resolve crash; Open Shelf therefore renders Lottie to ProRes 4444 and never appends a Lottie with a range.
- An animated GIF imports at 25 fps with alpha; Open Shelf converts GIFs itself to keep their timing.
- Live keyless source smoke test (`scripts/smoke-sources.js`): Openverse, Wikimedia, NASA and Internet Archive return results with https URLs.

## To verify in Resolve (v2)

Manual checklist for the v2 flow, not yet run. Tick each item once it has been checked.

- [ ] Marks set: the player shows a slot window of the exact length. Drag it, then **Place in slot** fills In to Out exactly (when the frame rates allow it; see below), from the chosen part.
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
- [ ] A 24 fps clip on a 30 fps timeline: a 120-frame slot fills exactly; a 104-frame slot places 103 frames with the "can't fill this slot exactly" warning, and the slot box shows the same hint before placing.
- [ ] A 30 fps clip on a 60 fps timeline: an even slot fills exactly; an odd one (say 105 frames) places 104 with the warning.
- [ ] A slot window dragged to the very end of a clip: Place fills the slot (or warns "Clip ran out N frames early" if the clip really is too short), and nothing lands past Out.
- [ ] A 25 fps timeline: a slot fills exactly with a 25 fps clip, and with a 30 fps clip as the floor rule predicts.
- [ ] A 59.94 fps timeline: a slot fills exactly with a 59.94 fps clip and with a 29.97 fps clip (even slot).
- [ ] Set In/Out in Resolve, click straight back to the plugin and press Place before it refreshes: MODE_CHANGED (marks newly set or cleared) or MARKS_CHANGED (marks moved) is shown, nothing is placed, and the player switches to the new state at once. Placing again then works.
- [ ] Scene ticks line up with the picture: scrub to a tick and the cut is on that frame (or the next one).
- [ ] After a first placement, a 29.97 clip's window matches Resolve exactly (the player uses Resolve's frame count from then on).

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

Runs Node's built-in test runner over `tests/`. It covers the pure logic (URL and `&t=` parsing, timecode and frame maths across frame rates, track selection, format selection, folder resolution, queue, cache, settings, library, search, analysis, the media protocol, placement and the player's slot/handle/key logic) using a fake Resolve. Resolve behaviour itself is covered by the checklists above. `node scripts/smoke-sources.js "<query>"` is a live check of the keyless Open Shelf sources.

Layout of `plugin/`:

- `manifest.xml`, `main.js`, `preload.js`: the plugin entry. `main.js` loads `WorkflowIntegration.node`, creates the window and wires the IPC; `preload.js` exposes a narrow API to the sandboxed renderer.
- `core/`: shared main-process code. `resolve-bridge.js` (all Resolve calls), `settings.js`, `library.js`, `media-protocol.js`, `tools.js` (locate and install yt-dlp, ffmpeg, encoder detection), `proc.js`, `paths.js`, `safe-copy.js` (the `.part`, no-overwrite file copy), `timeline-math.js` (also loaded by the renderer as a script), `ipc-guard.js`.
- `apps/open-shelf/`: main-side logic for Open Shelf: `ipc.js`, `service.js`, `aggregator.js`, `sources/` (one adapter per source), `licence.js`, `credits.js`, `placer.js`, `convert.js` and `lottie-render*` (GIF and Lottie conversion), `browse.js` and `capture.js` (browser panel), `freesound-auth.js`, `http.js`.
- `apps/clip-grabber/`: main-side logic for the app: `ipc.js`, `library-ipc.js`, `service.js`, `queue.js`, `placer.js`, `search.js`, `analysis.js`, `ytdlp.js`, `formats.js`, `cache.js`, `url.js`.
- `ui/`: the renderer. `index.html`, `shell.js` and `shell.css` (the rail, settings sheet, confirm dialog and toasts), `tokens.css` (design tokens), `apps/clip-grabber/`, `apps/open-shelf/` and `apps/library/` (the apps' screens), `preview.html` and `dev/mock-suite.js` (browser preview).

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
| `?marks=0` | No In/Out on the timeline (free mode); same as `?ctx=nomarks`. `__mock.setMarks(true\|false)` switches it live and `__mock.moveMarks(in, out)` moves them; a Place before the next poll gets MODE_CHANGED / MARKS_CHANGED |
| `?ctx=nomarks\|off\|hang\|slow` | Timeline without marks, Resolve disconnected, no answer, or a stale answer |
| `?setup=1` | yt-dlp missing (setup card); `?setup=ffmpeg` also hides ffmpeg and Node |
| `?lib=down` | Library unavailable (also `?library=unavailable`) |
| `?delete=busy` | Library delete fails as if the file were in use |
| `?place=<reason>` | Place answers `{ok: false, reason}`; `?place=throw` rejects |
| `?short=<sec>` | The clip is that much shorter for a slot placement ("Clip ran out ...") |
| `?tlfps=<fps>` | Timeline frame rate (default 24). `?tlfps=60` with `__mock.moveMarks(100, 204)` gives a 105-frame slot the 30 fps sample can't fill exactly |
| `?copy=1` | A placement reports `copied: true` (Recent reloads) |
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

Open Shelf items keep their licence in the library, in the Media Pool clip's Comments and in a timeline marker, and credit-required items are listed in `credits.txt`; check the conditions before delivery, especially for items badged non-commercial.

Downloading from YouTube may go against YouTube's terms of service, depending on the video and how it is used. To help check credits and licensing before delivery, the source URL is saved in each imported clip's **Comments** metadata in the Media Pool, and the credit marker carries the title, channel and link on the timeline.
