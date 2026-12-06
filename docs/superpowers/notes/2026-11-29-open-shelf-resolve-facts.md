# Open Shelf: Resolve facts

Measured 2026-11-29 against DaVinci Resolve Studio 21.1.0.14 through the Python scripting API, in the project "Editing Suite", on a temporary 30 fps timeline (`tmp-os-30`, start frame 0). Test media came from `scripts/make-test-media.js`.

## Nested bins
`MediaPool.AddSubFolder(root, 'X')`, then `AddSubFolder(X, 'Open Shelf')`, then `AddSubFolder(that, 'SFX')` all work, and `GetSubFolderList()` returns them in order. **Supported.**

## MoveClips
`MediaPool.MoveClips([item], targetFolder)` returns `true`. The source bin's `GetClipList()` count drops by one and the target's rises by one. **Supported.**

## Keywords
`SetMetadata('Keywords', s)` returns `true`, and `GetMetadata('Keywords')` returns `s` verbatim, with spacing preserved: `'SFX,whoosh'` reads back as `'SFX,whoosh'`, and `'SFX, whoosh, client tag'` as `'SFX, whoosh, client tag'`.
- Use: **write with `', '` and split with `/\s*,\s*/`**, dropping empties.
- Resolve's Keywords field is comma-separated. Spaces inside a keyword ("client tag") are kept.

## Still append
A still (`still.png`) imports as `Type 'Still'`, `FPS 24` (the project rate), `Frames '1'`.
- `AppendToTimeline` **ignores `startFrame`/`endFrame` for stills**. Both `0..150` and `0..75` gave a 150-frame item, which is Resolve's default still duration, 5 s.
- The way to set the length: `MediaPoolItem.SetMarkInOut(0, n - 1)` before the append (n in the still's FPS units), then append. `SetMarkInOut(0, 74)` gave **93** timeline frames at 30 fps, i.e. `floor(75 × 30 / 24)`: the same placedLength floor rule as video. `ClearMarkInOut()` afterwards returns `true`.
- With marks set, `startFrame`/`endFrame` are still ignored (the marks win).
- `unitsPerTlFrame` doesn't apply. Stills use **clip-FPS source frames through Media Pool marks**: `srcFrames = maxSrcFrames(durationTlFrames, stillFps, tlFps)`, `SetMarkInOut(0, srcFrames - 1)`, append with no range, then `ClearMarkInOut()`.
- `SetClipProperty('Duration', …)` returns `false` (not settable).

## Audio-only append
A WAV or MP3 imports as `Type 'Audio'`, `FPS 24` (the project rate), `Frames ''` (empty), `Duration '00:00:03:00'`.
- `AppendToTimeline({startFrame: 0, endFrame: 45, mediaType: 2, trackIndex: 2})` on the 30 fps timeline gave **56** frames = `floor(45 × 30 / 24)`. So audio `startFrame`/`endFrame` are **source frames at the clip's reported FPS** (the project rate), and the placed length follows the same floor rule.
- `Frames` is empty, so compute `clipFrames = round(durationSeconds × clipFps)` from the `Duration` timecode, with the timecode read at the clip FPS.
- The 23.976 fps timeline check is **not measured**: Resolve closed during that script (see the Lottie heading). On 2026-12-06, `Timeline.SetSetting('timelineFrameRate', '23.976')` returned `false` (also `'23.98'`), and the project rate can't change once the project has timelines, so a 23.976 timeline couldn't be made by script in this project. Measured instead on a 24 fps timeline: WAV `0..45` placed exactly 45 frames (clip FPS 24).

## Loop pieces at mismatched rates (2026-12-06)
A 60-frame 30 fps clip on a 24 fps timeline, appended as `loopPieces` planned for a 150-frame slot (`0..60` at 0, 48, 96 and `0..8` at 144) in one `AppendToTimeline` call, gave items [0,48), [48,96), [96,144), [144,150). That is exactly the predicted 48/48/48/6, contiguous, ending at the slot's end.

## SetFades
- On an audio timeline item, `SetFades({FadeIn: 15, FadeOut: 30})` returns `true` and `GetFades()` returns `{FadeIn: 15.0, FadeOut: 30.0}`.
- It also works on a video item (10/10). **Supported**, in timeline frames.

## Back-to-back appends
3 × `clip-2s-30.mp4` (0..60) at record frames r, r+60, r+120:
- **One `AppendToTimeline` call with 3 clipInfos:** items [600,660), [660,720), [720,780).
- **3 separate calls:** [900,960), [960,1020), [1020,1080).

No gaps and no overlaps either way. **Use one call with all pieces.**

## Crop scaling
- `resolve.SCALE_CROP = 1`, `SCALE_FIT = 2`, `SCALE_FILL = 3`, `SCALE_STRETCH = 4`.
- `TimelineItem.SetProperty('Scaling', 0..4)` all return `true`, and `GetProperty('Scaling')` reads them back.
- **Crop = 1**: a 400×400 clip on a 1920×1080 timeline shows at native size, centred.

## ProRes 4444 alpha
`alpha-2s.mov` (ProRes 4444, `yuva444p12le` as encoded) imports with `Alpha mode 'Straight'` (auto-detected). On V4 over a clip on V3, an exported frame shows the red square composited over the clip with the background visible around it. **Transparency works with no extra settings.**

## Lottie import
`ImportMedia([lottie.json])` imports it as `Type 'Geometry'`, with `FPS` null, `Frames ''` and `Duration ''`.
- `AppendToTimeline` with **no range** placed a 60-frame item: the Lottie's `op − ip` at its `fr` 30, on a 30 fps timeline. It renders with a transparent background over the tracks below.
- **Supported natively**, but Resolve reports no FPS or frame count, so placement must read `fr`, `ip` and `op` from the JSON file itself.
- **Resolve closed** (the `Resolve.exe` process exited) during the next script. That script appended the Lottie with `startFrame: 0, endFrame: 30` and then created a 23.976 timeline. The Lottie range append is the likely cause.
  - **Ruling:** never pass `startFrame`/`endFrame` for Lottie items.
  - Place a Lottie only whole (no range), at the playhead or as the first piece of a slot; loop it by appending whole copies back to back, and trim nothing.
  - Alternatively, render Lottie to ProRes 4444 (the Task 11 fallback) when a slot needs a partial piece.
  - **Decision for the build:** Lottie downloads are rendered to ProRes 4444 (`lottie-render`), so placement never touches Geometry items. This sidesteps the crash and the missing FPS/Frames.

## Animated GIF import
`anim.gif` (30 frames at 10 fps, transparent background) imports as `Type 'Video'`, `FPS 25`, `Frames 75` and `Alpha mode 'Straight'`, so Resolve resamples it to 25 fps. A `0..75` append gave 90 frames at 30 fps. It composites with transparency. This is informational, since Task 11 converts GIFs anyway: conversion keeps the GIF's own timing instead of Resolve's 25 fps resample.

## Timeline start frame
On a timeline created by `CreateEmptyTimeline` with custom settings, `GetStartFrame()` was `0` and `GetStartTimecode()` was `00:00:00:00`. The existing code already uses `GetStartFrame()`.
