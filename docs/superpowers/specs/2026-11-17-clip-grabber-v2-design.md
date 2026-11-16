# Clip Grabber v2 — design

Date: 2026-11-17 · Status: approved 2026-11-17 · Builds on: `2026-11-14-clip-grabber-design.md` (v1, built and committed)

## Intent

You edit with a **marks-first** workflow:
1. Pick a spot on the timeline by setting In and Out.
2. Find B-roll.
3. Fit it into that slot exactly.

v1 does the download and the placement, but it imports blind: a typed "Start at" offset, video only (audio is hidden in Settings), and a fixed row of quality buttons. v2 makes choosing footage visual. You download, watch the clip inside the plugin, drag a window the exact length of your slot along the scrubber, and place it. Around that sit the features you picked, so the app fits your editing rather than being a generic downloader:
- YouTube search
- scene cuts and a filmstrip on the scrubber
- keyboard shortcuts
- auto fill frame
- clip colour and a credit marker
- a cross-project B-roll library

## Goals

1. **Only real qualities.** After a link is probed, list only the qualities this video actually has. Each one shows resolution and frame rate, codec, an approximate size, and HDR/"converts" tags when they apply. For example: `1080p60 · H.264 · ~182 MB`.
2. **Preview player.** A downloaded clip opens in a built-in player: play/pause, scrub, frame step.
3. **Slot mode (timeline has In/Out).**
   - A selection window, locked to the slot's length, sits on the scrubber. You drag it to choose the part of the source that fills the slot.
   - Playback loops the window.
   - The timeline slot (timecodes, duration, target track) is shown live and follows the timeline if you change your marks.
   - **Place in slot** puts exactly that part into the slot.
4. **Free mode (no timeline marks).** You set In/Out in the player (handles, or the I/O keys), then choose:
   - **Place at playhead:** the first free track ≥ V2, starting at the playhead.
   - **Add to Media Pool:** the clip lands in the bin with In/Out set on the Media Pool clip, ready to drag.
5. **Video / Video + Audio.** A toggle beside the place buttons, remembered between uses. With audio, the audio goes on the first free audio track ≥ A2. There is no audio-only option.
6. **YouTube search.** A search box in the plugin shows a results grid (thumbnail, title, channel, duration). There is a "Creative Commons only" filter, and a duration filter (any / under 4 min / 4–20 min / over 20 min). Clicking a result probes it and goes to the quality list.
7. **Scene cuts and filmstrip.**
   - After a download, the clip is analysed in the background. It gets a strip of thumbnails along the scrubber and tick marks at shot changes.
   - The selection window snaps to cuts. Hold Alt to drag freely.
   - The player works before analysis finishes.
8. **Keyboard shortcuts** in the plugin window:

   | Key | Action |
   |---|---|
   | Space | play/pause |
   | J / K / L | shuttle back / stop / forward |
   | I / O | set In / Out (free mode) |
   | ← / → | nudge the window or playhead one frame (Shift: 1 s) |
   | Enter | primary place action |
   | Esc | close the player |
   | Ctrl+F or / | focus search |
   | Ctrl+V | when not in a text field, paste a link |

   They are shown in a small "?" overlay.
9. **Auto fill frame.** When the clip's aspect ratio differs from the timeline's, the placed clip gets **Fill** scaling, so vertical or 4:3 B-roll covers the frame. Settings: Fill (default) / Fit / Off.
10. **Clip colour and credit marker.** Each placed clip:
    - gets a clip colour (default **Orange**, choosable);
    - gets a marker at its first frame, named with the video title, with the channel and URL in its note.

    Each can be turned off in Settings.
11. **B-roll library.** A second app on the rail, "Library", listing every clip downloaded in any project.
    - Search by title or channel.
    - Filter by project, quality, duration and tag.
    - Tags can be edited.
    - Open a clip in the player to place it.
    - Reveal the file, or delete it (with confirmation).
    - The Recent strip in Clip Grabber shows the newest library items.

## Non-goals (v2)

- Previewing by streaming before download, or downloading only the chosen part. Downloads stay full (v1 decision B).
- An export of the timeline's credits list (not picked).
- Speed-ramping or retiming a short clip to fill the slot. Slot placement with a too-short clip still places what's available and warns, as in v1.
- Audio-only import.
- Playlists, logins, cookies, and anything DRM-related.

## Anti-goals

- **A placement that doesn't match what you chose:** wrong part of the source, off by frames, past Out, or over existing clips.
- **A player or analysis that makes Resolve sluggish.** Analysis runs in the background at low priority, one clip at a time.
- **A cluttered window.** The player replaces the preview card instead of stacking more panels.
- **Breaking v1 behaviour** that v2 doesn't change, such as the snapshot taken at click time, never overwriting files, and project-switch safety.

## Constraints

- Same platform as v1: Resolve Studio 21.1 on Windows 11, a Workflow Integration plugin running on Electron 36, sandboxed renderer, strict CSP.
- **Resolve API support (checked):**
  - `TimelineItem` property `Scaling` (`SCALE_FILL` / `SCALE_FIT`), `TimelineItem.SetClipColor`, `TimelineItem.AddMarker(frameId, color, name, note, duration, customData)`.
  - `MediaPoolItem.SetMarkInOut(in, out)`.
  - `Timeline.GetCurrentTimecode` (the playhead).
  - All existing v1 calls.
- **Frame conventions** come from v1's measurements (marks relative and inclusive; the append end exclusive) and v1's `sourceRange` rule R22 (fill exactly, never past Out).
- **Search** uses yt-dlp:
  - Plain search: `ytsearchN:<query>` with `--flat-playlist -J`.
  - The Creative Commons filter uses YouTube's results URL with the CC filter parameter (`…/results?search_query=…&sp=EgIwAQ%3D%3D`), which yt-dlp accepts.
- **Analysis** uses the ffmpeg already found by the app. Scene detection runs `select='gt(scene,T)'` and parses the `showinfo` timestamps. The filmstrip is one sprite image built by sampling at an even interval.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| ✔ | **Extend the existing plugin.** New player/selection UI; new main-side modules for media serving, analysis, search, library and placement options. | Reuses the tested download, queue and placement code and the approved look. This is the only approach that keeps everything in one window inside Resolve. |
| ✗ | Separate player app or external player (e.g. mpv) | Leaves Resolve, and can't show the slot window or snap to cuts. Works against the point of the change. |
| ✗ | Use Resolve's own source viewer for picking | Workflow Integration windows can't embed or drive the source viewer's scrubber the way this needs. |

**How the player reads files (my call):**
- **Chosen:** a private `es-media://` protocol registered in the main process. It serves only files present in the library (an allow-list) and supports byte ranges for seeking. The CSP gains `media-src es-media:` and `img-src es-media:` for the filmstrip.
- **Rejected:** loosening the CSP to `file:`, which would let the page load any local file.
- **Fallback:** if a file won't play (e.g. an HEVC file the GPU can't decode in Chromium), generate a 540p H.264 preview proxy with ffmpeg, cached alongside the analysis.

## Design

### Screen flow (Clip Grabber)

```
[Search | Paste link]  →  results grid (search)  →  Video card + quality list (only real qualities)
                                                   │
                                          [Download] (queue, as v1)
                                                   ↓
                          Player (replaces the card when the download finishes,
                                  or when a Queue/Recent/Library item is opened)
       ┌──────────────────────────────────────────────────────────────┐
       │ ▶ video                                                       │
       │ filmstrip ▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮▮  (scene ticks │ │   │)      │
       │ 0:00 ───────[■■■■ 5.0s ■■■■]────────────────────────── 9:56   │
       │ Slot 01:00:04:04 → 01:00:09:03 · 5.0s · V2   (or: Free range)   │
       │ (•) Video  ( ) Video + Audio                                    │
       │ [Place in slot]          free mode: [Place at playhead] [Add to Media Pool] │
       └──────────────────────────────────────────────────────────────┘
```

**The quality list (replaces the fixed pills):**
- Built from the probe and grouped by bucket (v1's letterbox-aware buckets).
- Each entry shows the actual height and fps, the codec family label, the size, and HDR/converts tags.
- Size is the sum of the chosen video and audio streams' `filesize`, or `filesize_approx` prefixed with `~`. When neither is known, it's omitted.
- The default is the stored default quality if it's available, otherwise the nearest lower one.

**Mode selection:**
- Slot mode applies when the current timeline has both In and Out; otherwise the player is in free mode.
- The mode follows live context polling. If you set marks while the player is open, it switches to slot mode and the window appears at the playhead position.

**Slot mode:**
- The window length is the source-frame count from `sourceRange` (R22) for the slot. It is fixed and can't be resized.
- If the clip is shorter than the slot, the window covers the whole clip and a warning shows the shortfall.
- The window's start can't go past `clipFrames − windowFrames`.
- The snapshot is taken at **Place**, not at download, per v1's "at click" rule. Placement uses the window's start as the offset.

**Free mode:**
- In and Out are handles on the scrubber, plus the I/O keys.
- **Place at playhead:** `recordFrame` = the playhead (frames from `GetCurrentTimecode` against the timeline start); the length is the chosen range converted to timeline frames. Uses the same track search (≥ 2, else a new track).
- **Add to Media Pool:** import (or reuse an existing pool item for that file), then `SetMarkInOut(inFrame, outFrame)` on the MediaPoolItem, in source frames. A toast confirms it.

**Placement options**, applied after a successful append:
- **Scaling:** Fill/Fit/Off. Apply when `|clipAspect − timelineAspect| > 0.01`. Set the item's `Scaling` property.
- **Clip colour:** `SetClipColor(colour)`.
- **Credit marker:** `AddMarker(0, markerColour, title, "<channel>\n<url>", 1, "editingsuite:<videoId>")`.
- With **Video + Audio**, apply colour to the audio item too. The marker goes on the video item only.
- A failure in any option is reported as a warning. It never undoes the placement.

### Analysis

- After a download completes, it's queued for analysis. The queue is a separate single-worker queue at below-normal process priority, so it never blocks downloads.
- **Outputs:**
  - `filmstrip.jpg`: N frames, N = clamp(duration/2 s, 20, 120), each 160 px wide, in one row.
  - `scenes.json`: cut times in seconds, threshold 0.35, ignoring cuts closer than 0.5 s to the previous one.
  - Optionally `proxy.mp4`.

  These go in `<destDir>\.editingsuite-cache\<videoId>-<height>\` and are reused if present.
- The player listens for "analysis ready" and adds the filmstrip and ticks in place.
- **Snapping:** the window's start (and in free mode, In and Out) snap to the nearest cut within 8 px. Alt disables it.

### Search

- A search field at the top of Clip Grabber. Enter runs the search, showing 20 results with "Load more" (fetching N+20).
- **Filters:**
  - Creative Commons: via the results URL.
  - Duration: filtered client-side from the result durations.
- Thumbnails come from the result data and are allowed by the existing CSP.
- Results are cached in memory per query + filter for the session.

### Library

- **Storage:** `library.json` in `%APPDATA%\EditingSuite\`. It replaces v1's capped `history` (migrated once on first run, with no cap). Writes are atomic.
- **Entry fields:** `{id, videoId, url, title, channel, thumbnail, duration, height, fps, codec, path, project, tags[], addedAt, lastUsedAt}`.
- **Shape:** a rail app with a toolbar (search, filters), a grid of cards, and a detail drawer (tags, open in player, reveal, delete).
- **Delete:** removes the file and the analysis cache, after confirmation.
- **Missing files:** marked "missing", with "Download again".
- The `es-media://` allow-list is derived from the library paths and their cache files.

### Settings additions

- Default import: Video / Video + Audio.
- Scaling: Fill / Fit / Off.
- Clip colour: on/off plus a colour choice from Resolve's clip colours.
- Credit marker: on/off plus a marker colour.
- Scene detection: on/off plus sensitivity (Low/Medium/High = 0.45 / 0.35 / 0.25).
- Default tags for new downloads (optional).

### Keyboard

A single key map in the renderer:
- Keys are ignored while a text field has focus, except Esc and Enter.
- Every action is also a visible button, so nothing is keyboard-only.

### Visual direction

Same approved look as v1 (dark, amber accent, system font). Before the UI is built, there's a mockup checkpoint covering the player in slot and free mode, the quality list, the search results and the Library, as in v1.

### What changes from v1's pipeline (answers from the builder check)

- **Download no longer imports or places anything.** v1's one-click "Download & Import" is removed, as you asked. Download fetches the file and adds it to the library. Then, if it was the download you just started, the player opens.
- **Importing happens only when you act in the player.** That means Place in slot, Place at playhead, or Add to Media Pool.
- **v1's "snapshot at click" rule now applies to those Place clicks.** The target project, timeline, marks or playhead, and the window or range are read at the moment you click and used as they were. v1's checks still apply between the click and the append: TIMELINE_CHANGED, PROJECT_CHANGED, the file-existence check, and never overwriting a file.
- **The queue, service and download code stay.** The import and place steps move out of the download job into a separate place action that reuses the bridge.
- **Placing always targets the project and timeline that are open when you click.** A clip from the library or another project can be placed anywhere; that is the point of the library.
  - With no project open, all three buttons are disabled with a reason.
  - With no timeline open, Place in slot and Place at playhead are disabled, but Add to Media Pool still works.
- **Library clips from another project's folder are copied into the current project's download folder** before import, just as v1's cache does. Each project's media stays in its own folder, which matches your per-project folder choice.
  - The copy becomes its own library entry, with project set to this project.
  - The library's "Project" filter means "downloaded or copied into".
  - Downloading the same video again in another project reuses an existing file by copying it (v1 cache behaviour).
- **Library delete removes that one file and its analysis cache.** The confirmation warns that any Resolve project using the file will show it as offline.
- **The mockup checkpoint is a blocking gate**, as in v1. The plan builds and tests the backend first: the media protocol, analysis, search, library, placement options and free-mode maths. Then the mockups go to you for approval, then the UI is built.
- **Small calls:**
  - The quality list shows one entry per height bucket, so the stored default stays a height.
  - Clips without an analysis cache (e.g. files migrated from v1) are analysed the first time they're opened.
  - The Video / Video + Audio toggle and its Settings default are the same stored value.

## Calls I made (please check)

1. The player **replaces** the video card. It doesn't open as a separate window.
2. In slot mode the window is **fixed length**, matching the slot exactly. To use a shorter piece, you adjust the timeline marks.
3. Free-mode **Add to Media Pool** sets In/Out on the pool clip. It doesn't create a separate subclip.
4. The player auto-opens when **the download you just started** finishes. Other finished downloads only show "Open" in the queue.
5. Scaling is applied only when aspect ratios differ, and **Fill** is the default.
6. Clip colour **Orange** and a **Blue** credit marker are the defaults.
7. The library has no size cap, replaces v1's 200-entry history, and v1 history is migrated into it.
8. Analysis caches live next to the downloads, in `.editingsuite-cache`.
9. The Creative Commons filter is offered because it helps with licensing. It doesn't change anything else.
10. Download no longer imports. Import and placement happen only from the player.
11. Library clips from another project are copied into this project's folder before import.

## Left to the builder

- Exact IPC names and module split.
- Sprite and thumbnail parameters within the bounds above.
- How `es-media://` maps a request to an allow-listed path. Use an opaque id, never a raw path in the URL.
- The ffmpeg command lines.
- The library migration code.
- The exact layout, within the mockup checkpoint.
