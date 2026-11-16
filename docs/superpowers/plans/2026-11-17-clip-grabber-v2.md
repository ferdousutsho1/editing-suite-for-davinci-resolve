# Clip Grabber v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Clip Grabber from blind one-click import into a visual, marks-first B-roll tool. You download a clip, preview it in the plugin, then either drag a slot-length window or set a free In/Out range, and place it with video only or video + audio. Around that sit YouTube search, scene cuts with a filmstrip, keyboard shortcuts, auto fill frame, clip colour with a credit marker, and a cross-project B-roll library.

**Architecture:** This extends the existing v1 plugin (`plugin/`).

- **Downloads stop importing.** The service's job becomes download → add to the library → queue analysis.
- **A new `placer` does all importing and placement**, through an extended bridge (`placeRange`, `addToMediaPool`), and applies the scaling, colour and marker options.
- **A private `es-media://` protocol** serves only library files and their analysis artefacts to the renderer's `<video>` and `<img>` elements.
- **New main-side modules:** `library`, `media-protocol`, `analysis` and `search`.
- **The renderer** gets a quality list, search results, a player with a pure logic module (`player-logic.js`), and a Library rail app.

**Tech Stack:** Electron 36 (provided by Resolve), CommonJS, no npm runtime dependencies, `node --test` on system Node v25 (the code must also run on Node 22), yt-dlp, ffmpeg 8.1.1, and the DaVinci Resolve 21.1 promise scripting API.

**Spec:** `docs/superpowers/specs/2026-11-17-clip-grabber-v2-design.md` (v2, approved). The v1 spec `docs/superpowers/specs/2026-11-14-clip-grabber-design.md` still governs anything v2 doesn't change.

## Global Constraints

- **Platform:** Windows 11, DaVinci Resolve Studio 21.1, a Workflow Integration plugin.
- **Electron security:**
  - The renderer runs with `sandbox` and `contextIsolation` on and `nodeIntegration` off, and uses only `window.suite`.
  - Every IPC handler goes through `guardIpcMain` (sender = `ui/index.html`).
  - No `innerHTML` with untrusted data.
- **CSP:** exactly `default-src 'self'; img-src 'self' https://*.ytimg.com https://*.ggpht.com data: es-media:; media-src es-media:; style-src 'self'; script-src 'self'`. No inline scripts or styles.
- **Frame conventions (measured in v1):**
  - Marks are relative to the timeline start and inclusive; the In mark relative frame is placed at `recordFrame = start + in`.
  - The AppendToTimeline `endFrame` is exclusive.
  - `sourceRange` follows R22: fill exactly, never past Out.
- **Download behaviour:**
  - Download never imports or places. Import and placement happen only from player actions: **Place in slot**, **Place at playhead**, **Add to Media Pool**.
  - The snapshot is taken at the Place click (project, timeline, marks or playhead, range).
  - Before the append, the placer checks TIMELINE_CHANGED and PROJECT_CHANGED (v1 rules).
  - Files are never overwritten (v1).
- **Tracks:** placement never uses track 1 (V1/A1). It uses the lowest free track ≥ 2, else adds a track.
- **Audio:** a Video / Video + Audio toggle, stored as the setting `importAudio` (boolean, default `false`). It replaces v1's `bringAudio`, which is migrated. Audio goes to the first free audio track ≥ A2. There is no audio-only import.
- **Scaling:** setting `scaling`: `'fill'` (default), `'fit'` or `'off'`. It is applied only when `|clipAspect − timelineAspect| > 0.01`.
- **Clip colour:** setting `clipColor: {enabled: true, color: 'Orange'}`, applied to the video item and, with audio, the audio item.
- **Credit marker:** setting `creditMarker: {enabled: true, color: 'Blue'}` → `TimelineItem.AddMarker(0, color, title, channel + '\n' + url, 1, 'editingsuite:' + videoId)`, on the video item only.
- **Scene detection:** setting `sceneDetection: {enabled: true, sensitivity: 'medium'}`, where low/medium/high = 0.45/0.35/0.25. Cuts closer than 0.5 s to the previous cut are ignored.
- **Filmstrip:** N = clamp(round(duration / 2), 20, 120) frames, each 160 px wide, in one horizontal sprite JPEG.
- **Analysis cache:** `<destDir>\.editingsuite-cache\<videoId>-<height>\` holding `filmstrip.jpg`, `scenes.json` and (on demand) `proxy.mp4`, a 540p H.264 fallback.
- **Library:** `%APPDATA%\EditingSuite\library.json`, written atomically, with no cap. v1 `history` is migrated once.
  - Entry fields: `{id, videoId, url, title, channel, thumbnail, duration, height, fps, codec, path, project, tags, addedAt, lastUsedAt}`.
  - Library clips from another project's folder are copied into the current project's download folder before import, and the copy becomes its own entry.
- **Search:**
  - `ytsearch<N>:<query>` with `--flat-playlist -J`, 20 per page, with "Load more" re-querying with N+20.
  - The Creative Commons filter uses `https://www.youtube.com/results?search_query=<q>&sp=EgIwAQ%3D%3D`.
  - Duration filter: any / `<240 s` / `240–1200 s` / `>1200 s`, applied client-side.
- **Quality list:** one entry per available height bucket (v1 letterbox-aware buckets), showing actual height + fps, the codec label, `~size`, and HDR/converts tags.
- **Keys:** Space, J/K/L, I/O (free mode), ←/→ (1 frame; Shift = 1 s), Enter (primary place), Esc (close player), Ctrl+F or `/` (search), Ctrl+V outside fields (paste link). Ignored in text fields except Esc and Enter. Every action also has a visible button. A `?` overlay lists them.
- **Visual:** the approved v1 look (tokens.css), dark with an amber accent and the system font. The new screens need the user's approval of a mockup (Task 8) before Tasks 9–11.
- **Commits:** on `main`, never pushed. Each message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The clip is shorter than the slot.** The window covers the whole clip, a warning shows the shortfall, and placement places what exists. Pinned in Task 9 (`window covers whole clip when clip shorter than slot`) and in the existing bridge test.
2. **Timeline marks change while the player is open** (longer or shorter slot, or marks cleared). The window resizes and stays inside the clip, or the player switches to free mode. Pinned in Task 9 (`slot change re-clamps window`, `marks cleared switches to free`).
3. **`<video>` seeking sends Range requests**: `bytes=N-`, `bytes=A-B`, a suffix range `bytes=-N`, and a start past EOF. The protocol must answer 206 with the right `Content-Range`, or 416. Pinned in Task 3 (`parseRange cases`).
4. **A library file deleted or moved outside the app.** `es-media` answers 404, the player shows "File missing — Download again", and the library marks the entry missing. Pinned in Task 2 (`list marks missing files`) and Task 3 (`unknown or missing id → 404`).
5. **A drop-frame 29.97 timeline**, where the playhead timecode uses `;`. Place at playhead must compute the right `recordFrame`. Pinned in Task 6 (`timecodeToFrames drop-frame`).

---

## File Structure

```
plugin/core/library.js                 NEW  createLibrary(dir, {exists}) — entries, tags, migration, atomic writes
plugin/core/media-protocol.js          NEW  parseRange, createMediaRegistry, handleMediaRequest; scheme registration in main.js
plugin/core/settings.js                MOD  new keys + bringAudio→importAudio migration; history kept read-only for migration
plugin/core/timeline-math.js           MOD  timecodeToFrames, freeRange (seconds→source frames + timeline length)
plugin/core/resolve-bridge.js          MOD  getContext adds playheadFrame/resolution/dropFrame; placeRange, addToMediaPool, applyPlacementOptions
plugin/apps/clip-grabber/formats.js    MOD  availableQualities(info)
plugin/apps/clip-grabber/analysis.js   NEW  filmstripCount, buildFilmstripArgs, buildSceneArgs, parseSceneTimes, buildProxyArgs, createAnalyzer
plugin/apps/clip-grabber/search.js     NEW  buildSearchTarget, parseSearchResults, filterByDuration, search
plugin/apps/clip-grabber/service.js    MOD  runJob = download → library.add → analyzer.enqueue (no import)
plugin/apps/clip-grabber/placer.js     NEW  createPlacer — snapshot at click, cross-project copy, import, place/pool, options
plugin/apps/clip-grabber/cache.js      MOD  findCached reads library entries
plugin/apps/clip-grabber/ipc.js        MOD  new channels (below); removes importToResolve / placeAgain
plugin/main.js / plugin/preload.js     MOD  wiring, scheme, new channels
plugin/ui/index.html, preview.html     MOD  CSP, new scripts
plugin/ui/apps/clip-grabber/player-logic.js  NEW pure: window/handles/snap/clamp/keys
plugin/ui/apps/clip-grabber/player-view.js   NEW player UI
plugin/ui/apps/clip-grabber/search-view.js   NEW search UI
plugin/ui/apps/clip-grabber/view.js, queue-view.js, settings-view.js, format.js, view.css  MOD
plugin/ui/apps/library/library-view.js, library.css  NEW rail app
plugin/ui/dev/mock-suite.js            MOD  mocks for new channels
tests/library.test.js, media-protocol.test.js, analysis.test.js, search.test.js, placer.test.js, player-logic.test.js  NEW
```

**IPC channels (Task 7 creates them; Tasks 9–11 consume them; `window.suite` names in brackets):**
- `grabber:probe(url, {force})` → `{meta, qualities: availableQualities(info), normalized}` [`grabber.probe`]
- `grabber:search({query, cc, page})` → `{results, hasMore}` [`grabber.search`]
- `grabber:download({url, height})` → job id [`grabber.download`]
- `grabber:cancel(id)`, `grabber:list()`, event `grabber:jobs`. JobState gains `entryId` (set when done).
- `grabber:place({entryId, mode: 'slot'|'playhead'|'pool', startSec, endSec?, withAudio})` → `PlaceOutcome` [`grabber.place`]
- `library:list({query, project, height, tag})` → `LibraryEntry[]` with a `missing` flag, plus `mediaId` and `cache {filmstrip, scenes}` media ids
- `library:get(id)`, `library:setTags(id, tags)`, `library:delete(id)`
- `analysis:get(entryId)` → `{status: 'none'|'queued'|'running'|'ready'|'failed', filmstripId, frames, scenes}`, event `analysis:ready`, `analysis:proxy(entryId)` → `mediaId`
- `resolve:context`, settings, tools, shell and clipboard: unchanged except the new settings keys.

---

### Task 1: Quality list with real qualities

**Files:** Modify `plugin/apps/clip-grabber/formats.js`. Test: `tests/formats.test.js`.

**Interfaces:** Produces:
- `availableQualities(info) -> Array<{height, label, fps, codec, codecLabel, hdr, converts, sizeBytes, sizeApprox}>`, sorted by height descending.
- Only buckets with a chosen stream are included.
- `label` = `${actualHeight}p${fps > 30 ? Math.round(fps) : ''}`, e.g. `1080p60`, `720p`. `actualHeight` is the chosen stream's effective height snapped to the bucket.
- `codecLabel`: `'H.264' | 'AV1' | 'VP9 → H.265'`.
- `sizeBytes` = the chosen video's (`filesize` ?? `filesize_approx`) + the chosen audio's, or `null` if either is unknown. `sizeApprox` is true when either value was a `filesize_approx`.
- `qualityOptions` stays, because v1 code still calls it until Task 9 removes the use.

- [ ] **Step 1: Write the failing tests.** Reuse the existing fixture in `tests/formats.test.js`, adding `fps: 60` and `filesize: 150_000_000` to `137`, and `filesize: 30_000_000` to `140`.
  - `availableQualities(info).map(q => q.height)` equals the available heights descending, and contains no 480 (the fixture has none).
  - The entry for 1080: `label === '1080p60'`, `codecLabel === 'H.264'`, `sizeBytes === 180_000_000`, `sizeApprox === false`.
  - A stream with only `filesize_approx` → `sizeApprox === true`.
  - With no size data → `sizeBytes === null`.
  - A VP9-only bucket → `codecLabel === 'VP9 → H.265'` and `converts === true`.
  - An HDR-only bucket → `hdr === true`.
- [ ] **Step 2:** Run `node --test tests/formats.test.js`. Expected: FAIL (`availableQualities` is not a function).
- [ ] **Step 3:** Implement `availableQualities`, reusing `videoCandidates`, `resolve`, `chooseAudio` and `isSdr`. Export it.
- [ ] **Step 4:** Run `npm test`. Expected: all PASS.
- [ ] **Step 5:** Commit: `feat(clip-grabber): available-qualities list with fps, codec and size`.

---

### Task 2: Library store and settings migration

**Files:**
- Create: `plugin/core/library.js`
- Modify: `plugin/core/settings.js`, `plugin/apps/clip-grabber/cache.js`
- Test: `tests/library.test.js`, `tests/settings.test.js`, `tests/cache.test.js`

**Interfaces:** Produces:
- `createLibrary(dir, {exists = fs.existsSync, now = () => new Date().toISOString(), newId = crypto.randomUUID} = {})`, returning:
  - `list({query, project, height, tag} = {}) -> LibraryEntry[]`, newest `addedAt` first. Each entry gets a computed `missing: !exists(path)`. `query` matches title/channel case-insensitively.
  - `get(id) -> LibraryEntry | null`
  - `add(fields) -> LibraryEntry`. If an entry with the same `path` (case-insensitive) exists, update it instead and return it.
  - `touch(id)`, which sets `lastUsedAt`.
  - `setTags(id, tags: string[])`: tags are trimmed, de-duplicated case-insensitively, empty ones dropped, at most 20 tags of at most 40 characters each, else `Error('Invalid tags')`.
  - `remove(id)`
  - `findByVideo(videoId, height) -> LibraryEntry[]`
  - `migrateHistory(history: v1HistoryEntry[])`. It runs only if `library.json` doesn't exist yet; it maps `{videoId, url, title, channel, thumbnail, height, path, project, at}` to entries with `tags: []` and `addedAt: at`.
- `LibraryEntry = {id, videoId, url, title, channel, thumbnail, duration, height, fps, codec, path, project, tags, addedAt, lastUsedAt}`
- Settings: `DEFAULTS` gains these keys:
  - `importAudio: false`
  - `scaling: 'fill'`
  - `clipColor: {enabled: true, color: 'Orange'}`
  - `creditMarker: {enabled: true, color: 'Blue'}`
  - `sceneDetection: {enabled: true, sensitivity: 'medium'}`
  - `defaultTags: []`

  `normalize` migrates a stored `bringAudio` boolean into `importAudio` (if `importAudio` is absent) and deletes `bringAudio`. `addHistory` is removed. `history` stays readable for the one-time migration.
- `findCached(entries, {videoId, height, destDir}, exists)`: the same contract as v1, but it reads `LibraryEntry[]` (`path`, `videoId`, `height`).

- [ ] **Step 1: Write the failing tests.**
  - `library.test.js`, each in a temp dir:
    - add then get
    - add with the same path updates rather than duplicating
    - `list` newest first
    - the `query` / `project` / `height` / `tag` filters
    - `list marks missing files` (a fake `exists` returning false → `missing: true`)
    - `setTags` normalisation and rejection
    - `remove`
    - `migrateHistory` maps 3 v1 entries, and running it again is a no-op
    - a corrupt `library.json` → backed up to `.bak` and an empty library is used
  - `settings.test.js`: a stored `{bringAudio: true}` loads as `importAudio === true` with no `bringAudio` key; the new defaults are present.
  - `cache.test.js`: adapt to the `LibraryEntry` shape.
- [ ] **Step 2:** Run `node --test tests/library.test.js tests/settings.test.js tests/cache.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement. The atomic write pattern is the same as `settings.js` (tmp + rename, `.bak` on corrupt). Remove `addHistory` and update any callers to compile (`service.js` is fully reworked in Task 7; for now make it call `library.add` through a dependency named `library`).
- [ ] **Step 4:** Run `npm test`. Expected: all PASS, with old history-based tests updated.
- [ ] **Step 5:** Commit: `feat(core): library store replaces capped history; settings v2 keys`.

---

### Task 3: es-media protocol

**Files:** Create `plugin/core/media-protocol.js`. Test: `tests/media-protocol.test.js`.

**Interfaces:** Produces:
- `parseRange(header: string|undefined, size: number) -> {start, end} | null | 'unsatisfiable'`. `end` is inclusive. It returns null when there's no header or it's malformed (which means: serve the whole file with 200).
- `createMediaRegistry({exists = fs.existsSync})`, returning:
  - `idFor(absPath) -> string`. The id is opaque and stable per path, e.g. a SHA-256 hex of the lowercased resolved path, first 32 characters.
  - `register(absPath) -> id`
  - `resolve(id) -> absPath | null`
  - `clear()`
- `handleMediaRequest(request: {url, headers}, registry, {fs}) -> Promise<{status, headers, body: ReadableStream|null}>`:
  - URL form: `es-media://file/<id>`.
  - Unknown id, or a file that's missing → 404.
  - A range → 206 with `Content-Range: bytes start-end/size`, `Accept-Ranges: bytes`, and `Content-Length`.
  - An unsatisfiable range → 416 with `Content-Range: bytes */size`.
  - Content-Type comes from the extension: `.mp4` `video/mp4`, `.jpg` `image/jpeg`, `.json` `application/json`.
  - The body is `fs.createReadStream(path, {start, end})`, wrapped with `Readable.toWeb`.
- `MEDIA_SCHEME = 'es-media'`, with privileges `{standard: true, secure: true, stream: true, supportFetchAPI: true}`. `main.js` calls `protocol.registerSchemesAsPrivileged` at top level (before ready) in Task 7.

- [ ] **Step 1: Write the failing tests.**
  - `parseRange cases`, with size 1000:
    - `'bytes=0-'` → `{0, 999}`
    - `'bytes=100-199'` → `{100, 199}`
    - `'bytes=-100'` → `{900, 999}`
    - `'bytes=900-5000'` → `{900, 999}`
    - `'bytes=1000-'` → `'unsatisfiable'`
    - `'bytes=abc'` → `null`
    - `undefined` → `null`
    - a multi-range `'bytes=0-1,5-6'` → `null` (serve full)
  - Registry: the same path in different case → the same id; `resolve` of an unknown id → null.
  - `handleMediaRequest`, with a temp 1000-byte file:
    - no Range → 200, Content-Length 1000
    - `Range: bytes=10-19` → 206 with the right `Content-Range` and a 10-byte body
    - `bytes=2000-` → 416
    - `unknown or missing id → 404` (an unregistered id, and a registered path then deleted)
- [ ] **Step 2:** Run `node --test tests/media-protocol.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement it, Node built-ins only (`crypto`, `fs`, `path`, `stream`).
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(core): es-media protocol with range support and an allow-list registry`.

---

### Task 4: Analysis — filmstrip, scene cuts and proxy

**Files:** Create `plugin/apps/clip-grabber/analysis.js`. Test: `tests/analysis.test.js`.

**Interfaces:**
- Consumes: `proc.run` (injectable), the ffmpeg path from `tools`.
- Produces:
  - `SENSITIVITY = {low: 0.45, medium: 0.35, high: 0.25}`
  - `filmstripCount(durationSec) -> int` = clamp(round(d / 2), 20, 120)
  - `buildFilmstripArgs(input, output, {durationSec, count}) -> string[]`, using `-vf fps=<count/duration>,scale=160:-2,tile=<count>x1` with `-frames:v 1 -q:v 4 -y`
  - `buildSceneArgs(input, threshold) -> string[]`, using `-vf select='gt(scene,T)',showinfo -an -f null -`
  - `parseSceneTimes(stderr, {minGapSec = 0.5}) -> number[]`, read from `showinfo` `pts_time:` values, ascending, de-duplicated, dropping any cut within `minGapSec` of the previously kept one
  - `buildProxyArgs(input, output) -> string[]`, producing 540p H.264 with AAC audio: `-vf scale=-2:540 -c:v libx264 -preset veryfast -crf 23 -c:a aac -b:a 128k -movflags +faststart -y`
  - `cacheDirFor(entry) -> string` = `path.join(path.dirname(entry.path), '.editingsuite-cache', `${entry.videoId}-${entry.height}`)`
  - `createAnalyzer({run, getFfmpeg, settings, exists, mkdir, writeFile, readFile, lowPriority = true})`, which is an EventEmitter with:
    - `enqueue(entry)`: idempotent per entry id
    - `status(entry) -> {status, filmstrip?, frames?, scenes?}`. Reads an existing cache first; returns `'ready'` without re-running.
    - `proxy(entry) -> Promise<string /*path*/>`
    - an `'ready'` event `(entryId, status)`
  - Work runs one entry at a time. With `lowPriority`, the child ffmpeg process gets `os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL)` after spawn, through a `run` option `onSpawn`. Add that option to `proc.run`: `onSpawn(child)` is called right after spawn.
  - When `sceneDetection.enabled` is false, scenes are `[]`.
  - A failure sets the status to `'failed'` and emits `'ready'`, with no throw.

- [ ] **Step 1: Write the failing tests.**
  - `filmstripCount(10) === 20`, `(100) === 50`, `(1000) === 120`.
  - The args builders contain the pinned flags.
  - `parseSceneTimes` on a fixture stderr holding `pts_time:1.2`, `1.5`, `4.0`, `4.0` and `9.75`, with the default gap → `[1.2, 4.0, 9.75]`.
  - `createAnalyzer` with a fake `run` that writes the expected files: enqueue the same entry twice → 2 ffmpeg calls (filmstrip + scenes), not 4. The status becomes `'ready'` with `frames` and `scenes`.
  - An existing cache → `'ready'` with no run.
  - A run failure → `'failed'` and the event is still emitted.
  - In `proc.test.js`: `onSpawn` receives the child process.
- [ ] **Step 2:** Run `node --test tests/analysis.test.js tests/proc.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Then run a real check: `node -e` against the Big Buck Bunny file from v1's smoke test, if it's still in the scratchpad, or a 10 s `testsrc` clip with a cut made by concatenating two sources. Confirm that `filmstrip.jpg` exists and the scenes are non-empty for the concatenated clip.
- [ ] **Step 5:** Commit: `feat(clip-grabber): background analysis — filmstrip, scene cuts, preview proxy`.

---

### Task 5: YouTube search

**Files:** Create `plugin/apps/clip-grabber/search.js`. Modify `plugin/apps/clip-grabber/ytdlp.js` (export `commonArgs` if it isn't already). Test: `tests/search.test.js`.

**Interfaces:** Produces:
- `buildSearchTarget(query, {cc = false, count = 20}) -> string`:
  - Not CC → `ytsearch<count>:<query>`.
  - CC → `https://www.youtube.com/results?search_query=<encodeURIComponent(query)>&sp=EgIwAQ%3D%3D`.
  - Trims the query and throws `Error('EMPTY_QUERY')` when it's empty.
- `buildSearchArgs(target, {count, tools}) -> string[]`: the common yt-dlp args plus `--flat-playlist -J`, with `--playlist-end <count>` for the CC URL form.
- `parseSearchResults(json) -> Array<{videoId, url, title, channel, duration, thumbnail, views}>`:
  - Reads `entries`. Drops entries without an 11-character id, and drops `/shorts/` duplicates of an id already seen.
  - The thumbnail is the largest from `thumbnails[]` that starts with `https://`, else `https://i.ytimg.com/vi/<id>/hqdefault.jpg`.
- `filterByDuration(results, filter: 'any'|'short'|'medium'|'long')`: short is under 240 s, medium is 240–1200 s, long is over 1200 s. A null duration only passes `'any'`.
- `search({query, cc, page}, tools, {run, signal}) -> Promise<{results, hasMore}>`:
  - count = 20 × page.
  - Returns the last 20 results (the new page).
  - `hasMore` = (number returned === count).
  - Times out after 30 s.

- [ ] **Step 1: Write the failing tests.**
  - The target strings for both modes; an empty query throws.
  - The args include `--flat-playlist`, `-J` and `--ignore-config`.
  - `parseSearchResults` against a fixture JSON with 3 entries, one without an id and one a shorts duplicate → 2 results with the expected fields.
  - The `filterByDuration` boundaries: 239 is short, 240 is medium, 1200 is medium, 1201 is long.
  - `search` with a fake `run`, page 2 → `--playlist-end` or count 40, returning results 21–40.
- [ ] **Step 2:** Run `node --test tests/search.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(clip-grabber): YouTube search with Creative Commons and duration filters`.

---

### Task 6: Bridge — range placement, Media Pool marks, placement options

**Files:** Modify `plugin/core/timeline-math.js` and `plugin/core/resolve-bridge.js`. Test: `tests/timeline-math.test.js`, `tests/resolve-bridge.test.js`.

**Interfaces:** Produces:
- `timecodeToFrames(tc: string, fps: number, dropFrame: boolean) -> int`. The frame count from 00:00:00:00, accepting `:` or `;` before the frames field. For drop-frame (29.97 or 59.94), use the standard drop-frame arithmetic: drop 2 (or 4) frame numbers each minute, except every 10th minute. Throws `Error('BAD_TIMECODE')` on a malformed string.
- `freeRange({startSec, endSec, tlFps, clipFps, clipFrames}) -> {startFrame, endFrame, srcFrames, placedTlFrames}`. Source frames = `round(sec × clipFps)`, clamped to the clip. `placedTlFrames = round(srcFrames × tlFps / clipFps)`. `endFrame` is exclusive. Throws `EMPTY_RANGE` if there's under 1 frame, and `BAD_INPUT` / `BAD_FPS` as `sourceRange` does.
- `getContext()` timeline object gains:
  - `playheadFrame` (absolute, from `GetCurrentTimecode` and `timecodeToFrames`)
  - `dropFrame` (from `GetSetting('timelineDropFrameTimecode') === '1'`)
  - `width` and `height` (`timelineResolutionWidth/Height`, parsed as ints)
- `bridge.placeRange(item, target, opts) -> PlaceResult`, which supersedes `placeClip`. In this task, keep `placeClip(item, snapshot, {bringAudio, offsetSec})` as a thin wrapper that calls `placeRange` with a slot target, so v1's service keeps working. Task 7 removes the wrapper.
  - `target`:
    - `{kind: 'slot', timelineId, timelineName, marks, offsetSec}` uses `sourceRange` and `recordFrame = start + marks.in`
    - `{kind: 'playhead', timelineId, timelineName, recordFrame, startSec, endSec}` uses `freeRange` and that `recordFrame`
  - `opts = {withAudio, scaling, clipColor: string|null, marker: {color, name, note, customData}|null}`
  - Keeps the v1 checks and reasons (`TIMELINE_CHANGED`, `NO_TIMELINE`, `OFFSET_PAST_END`, `EMPTY_RANGE`, `APPEND_FAILED`).
  - After a successful append, it calls `applyPlacementOptions(videoItem, audioItem|null, {scaling, clipColor, marker, clipAspect, timelineAspect})`, using the TimelineItems returned by `AppendToTimeline`.
  - The result adds `warnings: string[]`. An option failure becomes a warning such as `'Could not set clip color'`.
- `applyPlacementOptions`:
  - **Scaling:** `if (scaling !== 'off' && Math.abs(clipAspect − timelineAspect) > 0.01)`, call `videoItem.SetProperty('Scaling', <value>)`. The constant value comes from the measurement in Step 6.
  - **Colour:** `SetClipColor` on the video item, and on the audio item when present.
  - **Marker:** `AddMarker(0, …)` on the video item.
  - `clipAspect` comes from `item.GetClipProperty('Resolution')` (`"1920x1080"`).
- `bridge.addToMediaPool(item, {inFrame, outFrame}) -> {ok: boolean}`: `item.SetMarkInOut(inFrame, outFrame)`, with `outFrame` inclusive, as Media Pool marks are.

- [ ] **Step 1: Write the failing tests.**
  - `timecodeToFrames`:
    - `'01:00:00:00'` at 24, non-drop → 86400
    - `'00:01:00;02'` at 29.97, drop-frame → 1800
    - `'00:10:00;00'` at 29.97, drop-frame → 17982
    - `'01:00:00;00'` at 59.94, drop-frame → 215784
    - `'1:2:3'` → throws `BAD_TIMECODE`
  - `freeRange`: `{startSec: 2, endSec: 7, tlFps: 24, clipFps: 30, clipFrames: 3000}` → `startFrame` 60, `srcFrames` 150, `placedTlFrames` 120, `endFrame` 210; `endSec` past the clip end clamps; `endSec <= startSec` throws `EMPTY_RANGE`.
  - Bridge, using the existing promise fakes:
    - `placeRange` slot → the same append arguments as v1's `placeClip` test.
    - `placeRange` playhead with `recordFrame` 86500 → append `recordFrame` 86500.
    - Options: a 1080x1920 clip on a 1920x1080 timeline with `scaling: 'fill'` → `SetProperty('Scaling', FILL_VALUE)` is called; a 16:9 clip → not called; `clipColor: 'Orange'` → `SetClipColor('Orange')` on video and audio; the marker → `AddMarker(0,'Blue','Title','Chan\nurl',1,'editingsuite:id')`.
    - `SetClipColor` rejecting → placed true with a warnings entry.
    - `addToMediaPool` calls `SetMarkInOut(60, 209)`.
    - `getContext` exposes `playheadFrame`, `dropFrame`, `width` and `height`.
- [ ] **Step 2:** Run `node --test tests/timeline-math.test.js tests/resolve-bridge.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5: Check against real Resolve** using the DaVinci Resolve MCP `run_script` in the dedicated test project "Editing Suite" (create and delete temporary timelines and clips there, as in v1):
  1. Print `resolve.SCALE_FILL` / `SCALE_FIT`, and check that `item.SetProperty('Scaling', resolve.SCALE_FILL)` changes `GetProperty('Scaling')`. Set the constant in the bridge to what works through the JS API: the numeric value, or pass it through from the resolve object.
  2. Check that the TimelineItems returned by `AppendToTimeline` accept `SetClipColor` and `AddMarker`.
  3. Check that `MediaPoolItem.SetMarkInOut` then `GetMarkInOut` round-trips.
  4. On a 29.97 drop-frame timeline, set the playhead with `SetCurrentTimecode('01:00:10;00')` and confirm that `timecodeToFrames` matches `GetCurrentVideoItem`/placement at that point.
  5. Delete the temporary items afterwards.
- [ ] **Step 6:** Commit: `feat(core): range placement, Media Pool marks, scaling/colour/marker options`.

---

### Task 7: Pipeline and IPC rewire — download-only jobs, the placer, analysis and media wiring

**Files:**
- Create: `plugin/apps/clip-grabber/placer.js`
- Modify: `service.js`, `ipc.js`, `queue.js`, `plugin/main.js`, `plugin/preload.js`, `plugin/ui/dev/mock-suite.js`
- Test: `tests/placer.test.js`, `tests/service.test.js`, `tests/ipc.test.js`, `tests/queue.test.js`

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces:
  - **`service.runJob(job)`:** download only, keeping v1's cache, retry, re-probe, never-overwrite and cancel behaviour. When the file is in place:
    - `library.add({videoId, url, title, channel, thumbnail, duration, height, fps, codec, path, project: currentProjectName, tags: settings.defaultTags})`
    - `analyzer.enqueue(entry)`
    - return `{path, entryId}`

    No import, and no `snapshot` or `importToResolve` on jobs.
  - **`queue`:** JobState gains `entryId`. It drops `timelineId`, `timelineName`, `offsetSec` and `placed`.
  - **`createPlacer({bridge, library, settings, fs, destinationFor, getContext})`** → `place({entryId, mode, startSec, endSec, withAudio}) -> PlaceOutcome`:
    1. Snapshot now: `ctx = await getContext()`. Must not be stale; if it is, re-read once.
    2. Missing project → `{ok: false, reason: 'NO_PROJECT'}`. A mode other than pool with no timeline → `NO_TIMELINE`. Slot mode without marks → `NO_MARKS`.
    3. The entry must exist and its file must exist, else `FILE_MISSING`.
    4. If the entry's folder ≠ `destinationFor(ctx)`, copy into the destination (never overwriting an existing file; reuse it), and `library.add` the copy with `project = ctx.projectName`.
    5. Re-check that the project name is unchanged (`PROJECT_CHANGED`).
    6. `bridge.importFile(path, {binName, comment: url})`.
    7. By mode:
       - `pool`: convert `startSec`/`endSec` to source frames (clip FPS) and `addToMediaPool`.
       - `slot`: `placeRange` with a `{kind: 'slot', …, offsetSec: startSec}` target.
       - `playhead`: `placeRange` with `{kind: 'playhead', recordFrame: ctx.timeline.playheadFrame, startSec, endSec}`.
    8. Options come from settings (`scaling`, `clipColor.enabled ? color : null`, `creditMarker.enabled ? {color, name: title, note: channel + '\n' + url, customData: 'editingsuite:' + videoId} : null`).
    9. `library.touch(entryId)`.

    `PlaceOutcome = {ok: boolean, reason?, mode, trackIndex?, shortBySec?, warnings: string[], entryId}`.
  - **IPC:** the channels listed in the File Structure section. `grabber:enqueue` and `grabber:placeAgain` are removed. `shell:reveal`'s allow-list reads library paths.
  - **The media registry:** registers every library entry path plus its cache files. `library:list`, `library:get` and `analysis:get` return media ids, not paths.
  - **The analyzer's `'ready'` event** is forwarded as `analysis:ready` to the window (when not destroyed).
  - **`analysis:get` on an entry with status `'none'`** (e.g. migrated from v1) enqueues it, then returns `'queued'`. Analysis is lazy for old clips.
  - **`bridge.placeClip`** (the Task 6 wrapper) is removed now that nothing calls it.
  - **`main.js`:**
    - `protocol.registerSchemesAsPrivileged` at the top level.
    - `protocol.handle('es-media', req => handleMediaRequest(...))` after ready, on the default session, wrapping the result in `new Response(body, {status, headers})`.
    - The library is created in `app.getPath('appData')/EditingSuite` and migrated from `settings.get().history` once.
    - The analyzer is created with the tools' ffmpeg.
  - **The settings validators** gain the new keys:
    - `importAudio`: boolean
    - `scaling`: one of fill / fit / off
    - `clipColor` / `creditMarker`: `{enabled: boolean, color}`, where color ∈ Resolve's clip colours `['Orange','Apricot','Yellow','Lime','Olive','Green','Teal','Navy','Blue','Purple','Violet','Pink','Tan','Beige','Brown','Chocolate']` for clip colours, and the marker colours `['Blue','Cyan','Green','Yellow','Red','Pink','Purple','Fuchsia','Rose','Lavender','Sky','Mint','Lemon','Sand','Cocoa','Cream']`
    - `sceneDetection`: `{enabled: boolean, sensitivity: one of low / medium / high}`
    - `defaultTags`: array of strings, the same rules as setTags

- [ ] **Step 1: Write the failing tests.**
  - `placer.test.js`, with fakes:
    - Slot mode passes `offsetSec: startSec` and the marks from the context **read at the call**: the fake context changes after the call, and the target still holds the first one.
    - Playhead mode uses `playheadFrame`.
    - Pool mode calls `addToMediaPool` with the converted frames.
    - With no project → `NO_PROJECT`, and no import.
    - Slot with no marks → `NO_MARKS`.
    - A cross-project entry is copied to the destination and a new library entry is created.
    - An existing destination file is reused, not overwritten.
    - A file missing on disk → `FILE_MISSING`.
    - The options come from settings, and with `clipColor.enabled` false → `clipColor: null`.
    - `library.touch` is called.
  - `service.test.js`: a successful job calls `library.add` and `analyzer.enqueue` and never calls `bridge.importFile`. Keep the v1 retry, cache and cancel tests.
  - `ipc.test.js`:
    - `grabber:place` validation: a bad mode or a non-finite `startSec` → `Error('Invalid place request')`.
    - `library:setTags` validation.
    - `library:delete` removes the file and the cache, and is reflected in `shell:reveal` (the path is no longer allowed).
    - `analysis:get` returns media ids.
    - The new settings validators.
    - The removed channels aren't registered.
  - `queue.test.js`: `entryId` on done jobs.
- [ ] **Step 2:** Run `node --test tests/placer.test.js tests/service.test.js tests/ipc.test.js tests/queue.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement, and update `preload.js` and `mock-suite.js` (canned library of 4 entries, analysis ready with a filmstrip data URL and scenes, a search returning 6 results, and `place` returning ok with track 2). Leave the existing renderer working: until Task 9 the UI may call removed channels, so keep its current screens functional by having the Download button call `grabber.download`, and hide the v1 placement chips.
- [ ] **Step 4:** Run `npm test` and `node --check plugin/main.js plugin/preload.js`. Expected: all PASS.
- [ ] **Step 5:** Commit: `feat: download-only jobs, placer with snapshot-at-click, library/analysis/media IPC`.

---

### Task 8: Mockup checkpoint (user gate)

**Files:** Update the existing Design canvas artifact `https://claude.ai/artifact/7qVrtwsjnTbYHNhdAPbYVw` (sources in the session scratchpad `cg-canvas/project/`). The controller does this task.

- [ ] **Step 1: Add artboards in the approved v1 style:**
  - `Player-Slot.dc.html`: the player with the slot window, filmstrip, scene ticks, slot readout, the Video / Video + Audio toggle and Place in slot.
  - `Player-Free.dc.html`: In/Out handles, Place at playhead and Add to Media Pool.
  - `Quality.dc.html`: the real-qualities list.
  - `Search.dc.html`: results grid with filters.
  - `Library.dc.html`: rail app, grid, detail drawer with tags.
  - `Shortcuts.dc.html`: the `?` overlay.

  Interactive where cheap: dragging the slot window, the mode toggle.
- [ ] **Step 2:** Wait for the user to approve or ask for changes. Iterate until approved. **Do not start Task 9 before approval.**
- [ ] **Step 3:** Record any new tokens in `plugin/ui/tokens.css`, then commit: `design: v2 screens approved`.

---

### Task 9: Player and placement UI

**Files:**
- Create: `plugin/ui/apps/clip-grabber/player-logic.js` (UMD-lite, like `url.js`), `plugin/ui/apps/clip-grabber/player-view.js`
- Modify: `plugin/core/timeline-math.js` (UMD-lite wrapper only), `view.js`, `queue-view.js`, `view.css`, `index.html`, `preview.html`
- Test: `tests/player-logic.test.js`

**Interfaces:**
- Consumes: `grabber.place`, `analysis.get` / `onAnalysisReady`, `library.get`, `resolve.context`, `settings` (`importAudio`), and the media ids (`es-media://file/<id>`).
- Produces the pure functions in `player-logic.js`:
  - `slotWindow({slotTlFrames, tlFps, clipFps, clipDurationSec}) -> {lengthSec, shortBySec}`. The length is `srcFrames / clipFps`, taken from `sourceRange` (offset 0, `clipFrames = round(clipDurationSec × clipFps)`). **Don't copy the maths.** Make `plugin/core/timeline-math.js` UMD-lite like `url.js`: it keeps its CommonJS exports and attaches `globalThis.ClipGrabberTimelineMath` when `module` is undefined. The renderer loads it with `<script src="../core/timeline-math.js">`.
  - `clampWindow(startSec, lengthSec, clipDurationSec) -> startSec`
  - `snapTo(timeSec, cuts: number[], pxPerSec, thresholdPx = 8) -> timeSec`
  - `clampHandles({inSec, outSec}, clipDurationSec, minSec = 1 / clipFps)`
  - `nudge(timeSec, {frames, fps})`
  - `keyAction(event: {key, shiftKey, ctrlKey, altKey, targetIsField}, mode) -> action string | null`. Actions: `'playPause' | 'shuttleBack' | 'stop' | 'shuttleFwd' | 'markIn' | 'markOut' | 'nudgeBack' | 'nudgeFwd' | 'nudgeBackBig' | 'nudgeFwdBig' | 'place' | 'close' | 'focusSearch' | 'pasteLink' | 'help'`.
  - `modeFor(ctx) -> 'slot' | 'free'`
- Player behaviour (spec §Design):
  - It **replaces the video card** when the download the user just started finishes, or when Queue "Open", a Recent tile or a Library card is opened.
  - A `<video>` reads from `es-media://file/<mediaId>`. On a video `error`, call `analysis.proxy(entryId)` once and switch to the proxy.
  - The filmstrip is a background sprite, sized to the scrubber width. Scene ticks sit above it.
  - **Slot mode:** a fixed-length window you can drag (pointer events), snapping to cuts unless Alt is held. Playback loops inside the window.
  - **Free mode:** In/Out handles and I/O keys.
  - **The readout:**
    - slot: `Slot 01:00:04:04 → 01:00:09:03 · 5.0s · V2`
    - free: `In 0:12.4 → Out 0:17.9 · 5.5s`
  - **Video / Video + Audio:** a segmented toggle that saves `settings.update({importAudio})`.
  - **Buttons:**
    - slot: **Place in slot**
    - free: **Place at playhead** (primary) and **Add to Media Pool**
    - Both have a disabled state with a reason (no project / no timeline).
  - **Result toasts:** `Placed on V2` (plus each warning), `Added to Media Pool with In/Out set`. A reason maps to a sentence, e.g. `NO_TIMELINE` → "Open a timeline first".
  - **Keyboard:** one keydown listener on the player root that calls `keyAction`. The `?` overlay lists the keys.
  - Mode follows the context poll. When marks change, the window resizes and is re-clamped.

- [ ] **Step 1: Write the failing tests.**
  - `slotWindow` for 24 fps timeline / 30 fps clip with 120 slot frames → `lengthSec` 5.
  - `window covers whole clip when clip shorter than slot`: a slot of 10 s on a 6 s clip → `lengthSec` 6, `shortBySec` 4.
  - `clampWindow(9, 2, 10) === 8` and `clampWindow(-1, 2, 10) === 0`.
  - `snapTo(4.05, [4.0, 9.0], 100) === 4.0`, and `snapTo(4.2, [4.0], 100) === 4.2` (20 px away).
  - `slot change re-clamps window`: a window at start 8 with length 1 on a 10 s clip, then a new length of 4 → start 6.
  - `marks cleared switches to free` (`modeFor`).
  - `keyAction`:
    - `' '` → `playPause`
    - `'i'` in free mode → `markIn`, and in slot mode → null
    - `'ArrowRight'` with shift → `nudgeFwdBig`
    - `'Enter'` in a field → `place`
    - `'j'` in a field → null
- [ ] **Step 2:** Run `node --test tests/player-logic.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement `player-logic.js` and `player-view.js`, and wire them into `view.js` and `queue-view.js` (Queue rows get "Open"; Recent tiles open the player).
- [ ] **Step 4:** Run `npm test`. Then check the dev preview in the browser pane:
  - Open `plugin/ui/preview.html`. The mock has a playable sample MP4: generate one with ffmpeg into `plugin/ui/dev/sample.mp4` and gitignore it. The mock maps its media id to `dev/sample.mp4`, because the preview can't use `es-media`.
  - Check: dragging the window, snapping, the loop, switching modes with the mock marks on and off, every key in the map, both place buttons, the audio toggle persisting, and no console or CSP errors.
- [ ] **Step 5:** Commit: `feat(ui): preview player with slot window, free In/Out, placement and shortcuts`.

---

### Task 10: Quality list and search UI

**Files:**
- Create: `plugin/ui/apps/clip-grabber/search-view.js`
- Modify: `view.js`, `format.js`, `view.css`
- Test: `tests/ui-format.test.js`

**Interfaces:**
- Consumes: `grabber.probe` (`qualities`), `grabber.search`, `grabber.download`.
- Produces in `format.js`:
  - `formatBytes(n, approx) -> '~182 MB' | '1.4 GB' | ''`
  - `qualityLine(q) -> '1080p60 · H.264 · ~182 MB'`
  - `formatViews(n) -> '1.2M views'`
  - `formatDuration(sec) -> '9:56' | '1:02:03'`

**Behaviour:**
- **Quality list:** after a probe, the card lists only `qualities`, as a radio list. Each row shows `qualityLine` plus HDR/converts tags, and the stored default is preselected (else the nearest lower height). **Download** calls `grabber.download({url, height})`.
- **Search field:** sits above the link field with a magnifier icon; Ctrl+F and `/` focus it. Enter searches. Results show as a grid of cards (thumbnail with a duration badge, title, channel, views). The filters are a "Creative Commons" checkbox and duration chips (Any / Under 4 min / 4–20 min / Over 20 min). There's a **Load more** button.
- **Clicking a result** probes it and shows the quality card. The search results stay one click away (a "Back to results" link).
- **Paste link** and drop behave as in v1, going to probe and then the quality list.

- [ ] **Step 1: Write the failing tests.**
  - `formatBytes(182_000_000, true) === '~182 MB'`
  - `formatBytes(1_400_000_000, false) === '1.4 GB'`
  - `formatBytes(null) === ''`
  - `qualityLine` for the Task 1 fixture's 1080 entry → `'1080p60 · H.264 · 180 MB'`
  - `formatViews(1_234_567) === '1.2M views'`
  - `formatDuration(3723) === '1:02:03'`
- [ ] **Step 2:** Run `node --test tests/ui-format.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement. Remove the v1 quality pills and the "Start at" field (the player replaces it).
- [ ] **Step 4:** Run `npm test`, then check the preview: search, filters, load more, result → probe → quality list → download → player opens.
- [ ] **Step 5:** Commit: `feat(ui): real-quality list and in-plugin YouTube search`.

---

### Task 11: Library rail app and settings

**Files:**
- Create: `plugin/ui/apps/library/library-view.js`, `plugin/ui/apps/library/library.css`
- Modify: `settings-view.js`, `view.js` (Recent comes from `library.list`), `index.html`, `preview.html`

**Interfaces:**
- Consumes: `library.list/get/setTags/delete`, `shell.reveal`, `grabber.download` (for missing entries), and the player opener from Task 9, exposed as `ClipGrabber.openPlayer(entryId)`.
- Produces: `registerApp({id: 'library', name: 'Library', …})`, the second icon on the rail.

**Behaviour:**
- **Toolbar:** search (title/channel, debounced 200 ms), a project select (built from the entries), a height select, a tag select.
- **Grid of cards:** thumbnail, title, channel, duration, quality, project, tags, and a "Missing" badge when relevant.
- **Card actions:**
  - Click → switch to Clip Grabber and `openPlayer(entryId)`.
  - The ⋯ menu offers Edit tags, Reveal file, Delete. Delete confirms with: `Delete "<title>"? Resolve projects using this file will show it offline.`
  - A missing entry offers **Download again** (`grabber.download` with its url and height).
- **Detail drawer:** a tag editor (chips plus an input; Enter adds, Backspace removes the last chip) that saves through `setTags`. Errors show inline.
- **Settings sheet additions:**
  - Default import Video / Video + Audio (the same `importAudio` value)
  - Scaling Fill / Fit / Off
  - Clip colour: toggle plus a colour select
  - Credit marker: toggle plus a colour select
  - Scene detection: toggle plus sensitivity
  - Default tags (the chip editor)

  Remove the old "Bring audio" switch.

- [ ] **Step 1:** Implement, reusing the existing chip and toggle styles. Any pure helpers (e.g. tag-chip parsing) go in `format.js`, with tests in `tests/ui-format.test.js`: `parseTagInput('drone, City ,drone') → ['drone','City']`.
- [ ] **Step 2:** Run `npm test`. Check the preview: filters, open in player, tag editing, delete confirm, a missing entry's Download again, and each settings control persisting.
- [ ] **Step 3:** Commit: `feat(ui): B-roll library app and v2 settings`.

---

### Task 12: In-Resolve check and README

**Files:** Modify `README.md`.

- [ ] **Step 1:** Run `npm test` and `node --check` on all plugin JS. Expected: all pass.
- [ ] **Step 2:** Update the README for v2:
  - the new flow (search, quality list, download, player, slot/free placement, the audio toggle)
  - the shortcuts table
  - the Library
  - the new settings
  - the analysis cache folder
  - the `es-media` note under Development
  - "Download no longer imports"
- [ ] **Step 3:** Add the v2 "To verify in Resolve" checklist (unchecked; the user runs it):
  1. Marks set → player shows a slot window of the exact length → drag → Place in slot fills In to Out exactly, from the chosen part.
  2. Video + Audio places audio on A2+.
  3. No marks → free In/Out → Place at playhead lands at the playhead.
  4. Add to Media Pool → the pool clip has In/Out set.
  5. A vertical Short on a 16:9 timeline is placed filled.
  6. A placed clip is Orange with a Blue marker showing the title, channel and link.
  7. Scene ticks appear and the window snaps; Alt disables it.
  8. Search with CC on returns results, and a result downloads.
  9. Library: open, tag, delete, and Download again on a missing file.
  10. Every keyboard shortcut works.
  11. A 23.976 clip on a 24 fps timeline fills exactly.
  12. Playhead placement on a 29.97 DF timeline.
- [ ] **Step 4:** Commit: `docs: README for Clip Grabber v2`.
