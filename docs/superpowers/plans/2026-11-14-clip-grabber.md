# Clip Grabber Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A DaVinci Resolve Studio Workflow Integration plugin, "Editing Suite", whose first app, Clip Grabber, downloads a YouTube link at a chosen quality and imports it in one click. When the active timeline has In/Out marks, the marked length (starting at an offset into the source) is placed on the first free video track above V1.

**Architecture:** An Electron plugin loaded by Resolve. The **main process** owns everything with side effects:
- yt-dlp and ffmpeg child processes
- the filesystem and settings
- the Resolve promise API through `WorkflowIntegration.node`

A sandboxed, context-isolated **renderer** only draws the UI. It talks to the main process through a narrow `window.suite` API exposed by `preload.js`.

The logic is kept in pure modules, which are unit-tested with Node's built-in test runner:
- URL parsing
- format choice
- frame maths
- track choice
- folder resolution
- the cache
- progress parsing
- the queue

Resolve access sits behind a bridge that takes an injected `getResolve()`, so it can be tested with fakes.

**Tech Stack:**
- Electron 36 (provided by Resolve), CommonJS modules, no npm runtime dependencies
- `node --test` with system Node v25. The code must also run on the Node 22 inside Electron 36.
- yt-dlp.exe, ffmpeg 8.1.1 (on PATH), and system Node as yt-dlp's JavaScript runtime
- PowerShell for the install script

**Spec:** `docs/superpowers/specs/2026-11-14-clip-grabber-design.md`

## Global Constraints

- **Platform:**
  - Windows 11 with DaVinci Resolve Studio 21.1.
  - Plugin root: `C:\ProgramData\Blackmagic Design\DaVinci Resolve\Support\Workflow Integration Plugins\`.
- **Plugin identity:**
  - Plugin ID `com.editingsuite.resolve`, name "Editing Suite", app name "Clip Grabber".
  - The plugin folder name equals the plugin ID.
- **Electron security:**
  - `sandbox` and `contextIsolation` stay at their defaults (on). `nodeIntegration` is off.
  - The renderer never gets Node. It only uses the API exposed through `contextBridge`.
- **Resolve calls:**
  - All Resolve calls use `WorkflowIntegration.InitializePromise(PLUGIN_ID)` and `GetResolvePromise()`.
  - Every API method returns a Promise.
- **Storage locations:**
  - Settings: `%APPDATA%\EditingSuite\settings.json`.
  - Tools: `%LOCALAPPDATA%\EditingSuite\bin\`.
- **Media pool bin:** `YouTube B-Roll` by default. The source URL goes into the clip's `Comments` metadata.
- **Default download folder, first match wins:**
  1. the per-project override
  2. `<projectMediaLocation>\YouTube B-Roll`
  3. `<globalRoot>\<Project Name>`, where `globalRoot` defaults to `Documents\Editing Suite\Downloads`
- **Filename:** `<sanitized title> [<videoId>] <height>p.mp4`.
- **Quality:**
  - Options: Best, 2160, 1440, 1080 (default), 720, 480.
  - A video's height means its **short side**, so vertical videos are labelled correctly.
- **Codec preference at a height:**
  1. H.264 (`avc1`)
  2. AV1 (`av01`)
  3. VP9 (`vp9`/`vp09`), which needs a transcode
- **Audio preference:** AAC (`mp4a`), otherwise transcode to AAC 192k. Never keep VP9 or Opus in the output.
- **Transcode encoder:** `hevc_nvenc` if available, else `libx264 -crf 18`.
- **Timeline placement:**
  - Video only unless the "Bring audio" setting is on.
  - Track 1 (V1 / A1) is never used.
  - Use the lowest track ≥ 2 that's empty across the range, else add a new track.
- **Import snapshot:**
  - The job snapshot (timeline unique ID, In/Out, offset) is taken when the user clicks.
  - If the current timeline ID differs from the snapshot at import time, import to the media pool only and offer "Place on ‹timeline›".
  - If only one of In or Out is set, treat it as no marks.
- **No playlists:** yt-dlp always gets `--no-playlist`, and `list`/`index` URL parameters are stripped.
- **Closing the window:** if any job is active, ask "N downloads in progress — cancel and close?". Cancelling deletes the job's temp folder.
- **Git:** this folder isn't a repo yet. Task 1 runs `git init`. Commit after each task on `main`, as the first commits of a new local repo. Never push.

## Review Focus

1. **Vertical or Shorts video (1080×1920):** it must show as 1080p, not 1920p. Pinned in Task 3 (`vertical video uses short side`).
2. **Link shapes:**
   - `youtu.be/…`, `/shorts/…`, `m.youtube.com`, no scheme
   - `t=1m30s` and `t=90`
   - `&list=…&index=…`

   All must yield one canonical single-video URL plus the right start time. Pinned in Task 2.
3. **Start time past the end of the clip:** must give a clear error, never a zero-length or negative placement. Pinned in Task 4 (`offset past end throws`).
4. **Titles with `: " ? / \ | * < >`, emoji, reserved names (`CON`), trailing dots or 300 characters:** must give a valid Windows filename. Pinned in Task 5.
5. **Cancelling while yt-dlp has spawned ffmpeg (merge step):** both processes must die, and no `.part` or temp files may be left. Pinned in Task 6 (`cancel kills tree and removes tmp dir`, run against a fake long-running child process).

---

## File Structure

```
.gitignore                         node_modules, plugin/WorkflowIntegration.node, *.log
package.json                       {"scripts":{"test":"node --test tests/"}}  (no deps)
scripts/install.ps1                copy WorkflowIntegration.node + junction plugin → Resolve plugin root
scripts/smoke-download.js          manual: probe + download a URL through ytdlp.js
plugin/
  manifest.xml
  package.json                     {"main":"main.js"}
  main.js                          app lifecycle, window, close guard, wires IPC
  preload.js                       contextBridge → window.suite
  core/
    paths.js                       sanitizeFilename, buildFilename, resolveDestination
    settings.js                    createSettings(dir, defaults)
    resolve-bridge.js              createBridge(getResolve): getContext, importFile, placeClip
    timeline-math.js               markRange, sourceRange, pickTrack, constants
    tools.js                       locateTools, installYtDlp, updateYtDlp, detectEncoder
    proc.js                        run(cmd,args,{signal,onLine}) with tree-kill on abort
  apps/clip-grabber/
    url.js                         normalizeUrl, parseTimeInput
    formats.js                     qualityOptions, pickFormats
    ytdlp.js                       buildProbeArgs, buildDownloadArgs, buildTranscodeArgs,
                                   parseProgressLine, friendlyError, probe, download, transcode
    cache.js                       findCached
    queue.js                       createQueue
    service.js                     createGrabberService(deps).runJob
    ipc.js                         registerClipGrabberIpc(ipcMain, deps)
  ui/
    index.html                     CSP, shell markup
    tokens.css                     design tokens (from Task 9 mockup)
    shell.css / shell.js           left rail, app mounting, toasts
    apps/clip-grabber/view.js      Clip Grabber screen
    apps/clip-grabber/view.css
tests/                             one *.test.js per pure module (+ bridge/service with fakes)
```

---

### Task 1: Repo, plugin skeleton and Resolve connection check

This task scaffolds the repo and the plugin, then checks the Resolve API's exact frame conventions.

**Files:**
- Create: `.gitignore`, `package.json`, `scripts/install.ps1`
- Create: `plugin/manifest.xml`, `plugin/package.json`, `plugin/main.js`, `plugin/preload.js`, `plugin/ui/index.html`
- Create: `plugin/core/resolve-bridge.js` (only `getContext` in this task)
- Create: `plugin/core/timeline-math.js` (constants only in this task)

**Interfaces:**
- Produces:
  - `createBridge(getResolve: () => Promise<Resolve|null>) -> { getContext(): Promise<Context> }`
  - `Context = { connected: boolean, projectName: string|null, projectMediaLocation: string|null, timeline: null | { id: string, name: string, fps: number, startFrame: number, marks: {in:number,out:number,durationFrames:number}|null, plannedTrack: number|null } }`. In this task `marks` and `plannedTrack` stay `null`. Task 8 fills them in.
  - In `timeline-math.js`: `MARK_OUT_INCLUSIVE: boolean`, `APPEND_END_INCLUSIVE: boolean`, `ITEM_END_EXCLUSIVE: boolean`.

- [ ] **Step 1:** Run `git init -b main`. Write `.gitignore` and the root `package.json` (`"private": true`, script `test`: `node --test tests/`).
- [ ] **Step 2: Write `plugin/manifest.xml`.** Follow the format of Blackmagic's `SamplePromisePlugin` manifest, with `<Id>com.editingsuite.resolve</Id>`, `<Name>Editing Suite</Name>`, `<Version>0.1.0</Version>` and `<FilePath>main.js</FilePath>`.
- [ ] **Step 3: Write `plugin/main.js` and `plugin/preload.js`.**
  - Follow `SamplePromisePlugin/main.js` for `initialize()` / `getResolvePromise()` caching and `CleanUp()` on quit.
  - Window: 980×720, `minWidth` 760, `backgroundColor` `#0f1012`, menu removed, and the preload set.
  - `ui/index.html` shows the context JSON. Use IPC channel `resolve:context` → `bridge.getContext()`. Preload exposes `window.suite.resolve.context()`.
- [ ] **Step 4: Implement `getContext`.** It uses these calls:
  - `GetProjectManager().GetCurrentProject()`
  - `project.GetName()`
  - `project.GetSetting('projectMediaLocation')`
  - `project.GetCurrentTimeline()`
  - `timeline.GetUniqueId()`, `GetName()`, `GetStartFrame()`
  - `GetSetting('timelineFrameRate')`, parsed with `parseFloat`

  If Resolve is unreachable, return `connected: false` with null fields.
- [ ] **Step 5: Write `scripts/install.ps1`.**
  - Copy `WorkflowIntegration.node` from `$env:ProgramData\Blackmagic Design\DaVinci Resolve\Support\Developer\Workflow Integrations\Examples\SamplePlugin\` into `plugin\`.
  - Create a junction `…\Workflow Integration Plugins\com.editingsuite.resolve` → `<repo>\plugin`. Use `New-Item -ItemType Junction`, and replace any existing junction (not a real folder).
- [ ] **Step 6: Install and check in Resolve.**
  - Run `pwsh scripts/install.ps1`.
  - Tell the user: "Restart Resolve, then open Workspace → Workflow Integrations → Editing Suite."
  - Expected: the window shows `connected: true` with the current project name and timeline name and fps.
- [ ] **Step 7: Measure the frame conventions.**
  - **Ask the user first** before touching their open project.
  - Then use the DaVinci Resolve MCP `run_script` (Python, same API) on a **temporary timeline** in the current project:
    1. Make a 10s 30fps test clip with `ffmpeg -f lavfi -i testsrc=d=10:r=30 -pix_fmt yuv420p` in the scratchpad, and import it.
    2. `SetMarkInOut(100, 219)` on the timeline, then read back `GetMarkInOut()`. In Resolve's UI, does the marked duration show 120 or 119 frames?
    3. `AppendToTimeline([{mediaPoolItem, startFrame:0, endFrame:59, trackIndex:1, recordFrame: tlStart}])`, then read the item's `GetDuration()` (60 means the end is inclusive) and `GetEnd() - GetStart()`.
    4. Delete the temporary timeline and clip afterwards.
  - Set the three constants to match, each with a one-line comment giving the measured values.
- [ ] **Step 8:** Commit: `feat: plugin skeleton, Resolve bridge context, install script`.

---

### Task 2: URL and time parsing

**Files:** Create `plugin/apps/clip-grabber/url.js`. Test: `tests/url.test.js`.

**Interfaces:** Produces:
- `normalizeUrl(input: string) -> {url: string, videoId: string|null, startSec: number|null} | null`
- `parseTimeInput(text: string) -> number|null` (seconds)

- [ ] **Step 1: Write the failing tests.**
```js
test('strips playlist params and reads t', () => assert.deepEqual(
  normalizeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=4&t=90'),
  { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ', startSec: 90 }));
test('youtu.be with 1m30s', () => assert.deepEqual(
  normalizeUrl('https://youtu.be/dQw4w9WgXcQ?t=1m30s'),
  { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ', startSec: 90 }));
test('shorts', () => assert.equal(normalizeUrl('https://www.youtube.com/shorts/abcdefghijk').url,
  'https://www.youtube.com/watch?v=abcdefghijk'));
test('mobile host, no scheme', () => assert.equal(normalizeUrl('m.youtube.com/watch?v=dQw4w9WgXcQ').videoId, 'dQw4w9WgXcQ'));
test('other sites pass through', () => assert.deepEqual(normalizeUrl('https://vimeo.com/123456'),
  { url: 'https://vimeo.com/123456', videoId: null, startSec: null }));
test('garbage is null', () => assert.equal(normalizeUrl('not a url'), null));
test('parseTimeInput forms', () => {
  for (const [i, o] of [['45',45],['0:45',45],['1:02:03',3723],['1m30s',90],['90s',90],['',null],['abc',null],['1:75',null]])
    assert.equal(parseTimeInput(i), o, i);
});
```
- [ ] **Step 2:** Run `node --test tests/url.test.js`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement both functions.**
  - Use `URL`. A missing scheme gets `https://` added.
  - YouTube hosts: `youtube.com`, `www.`, `m.`, `music.`, `youtu.be`.
  - The video ID must match `/^[\w-]{11}$/`.
  - `t` is parsed with `parseTimeInput`.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(clip-grabber): URL and time parsing`.

---

### Task 3: Quality options and format choice

**Files:** Create `plugin/apps/clip-grabber/formats.js`. Test: `tests/formats.test.js`, with the fixture inline.

**Interfaces:** Produces:
- `QUALITIES = ['best', 2160, 1440, 1080, 720, 480]`
- `qualityOptions(info) -> Array<{key: 'best'|number, label: string, available: boolean, converts: boolean}>`. Labels are `'Best (2160p)'`, `'2160p'` and so on.
- `pickFormats(info, quality) -> {formatSpec: string, height: number, codec: 'avc1'|'av01'|'vp9', transcode: {video: boolean, audio: boolean}}`. It throws `Error('QUALITY_UNAVAILABLE')` if the quality isn't available.

The height of a format is `Math.min(width, height)`. A format qualifies for quality *h* when its short side equals *h*. Codec family is matched by prefix: `avc1`, `av01`, and `vp9` or `vp09`. Within a family, take the highest `tbr`.

- [ ] **Step 1: Write the failing tests.**
  - Fixture `info.formats`:
    - `137` avc1 1920×1080
    - `399` av01 1920×1080
    - `401` av01 3840×2160
    - `313` vp9 3840×2160
    - `271` vp9 2560×1440
    - `136` avc1 1280×720
    - `140` audio `mp4a.40.2` abr 129
    - `251` audio `opus` abr 160
  - Assertions:
    - `qualityOptions`:
      - 2160 → `{available: true, converts: false}`
      - 1440 → `{available: true, converts: true}`
      - 480 → `{available: false}`
      - the `best` label is `'Best (2160p)'`
    - `pickFormats(info, 1080)` → `{formatSpec: '137+140', height: 1080, codec: 'avc1', transcode: {video: false, audio: false}}`
    - `pickFormats(info, 2160).formatSpec === '401+140'`
    - `pickFormats(info, 1440)` → `formatSpec: '271+140'`, `transcode.video === true`
    - `pickFormats(info, 'best').height === 2160`
    - `pickFormats(info, 480)` throws `/QUALITY_UNAVAILABLE/`
    - `vertical video uses short side`: formats `{format_id: 'v', vcodec: 'avc1.64', width: 1080, height: 1920}` plus `140` → 1080 is available, and `pickFormats(...,1080).formatSpec === 'v+140'`
    - `no AAC → audio transcode`: with only `251` as audio, `formatSpec` ends `+251` and `transcode.audio === true`
    - A combined format (`acodec` ≠ `'none'` and a video codec) with no separate audio gives `formatSpec` = that ID alone.
- [ ] **Step 2:** Run `node --test tests/formats.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement it** using the rules in the Interfaces block above.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(clip-grabber): quality options and format choice`.

---

### Task 4: Timeline maths — marks, source range, track choice

**Files:** Modify `plugin/core/timeline-math.js`. Test: `tests/timeline-math.test.js`.

**Interfaces:** Produces:
- `markRange(markInOut) -> {in: number, out: number, durationFrames: number} | null`. Uses `markInOut.video`, and returns null unless both `in` and `out` are numbers. `durationFrames = out - in + (MARK_OUT_INCLUSIVE ? 1 : 0)`.
- `sourceRange({offsetSec, durationTlFrames, tlFps, clipFps, clipFrames}) -> {startFrame, endFrame, srcFrames, placedTlFrames, shortBySec}`. The rules:
  - `startFrame = round(offsetSec*clipFps)`
  - `want = round(durationTlFrames*clipFps/tlFps)`
  - `srcFrames = min(want, clipFrames - startFrame)`
  - `endFrame = startFrame + srcFrames - (APPEND_END_INCLUSIVE ? 1 : 0)`
  - `placedTlFrames = round(srcFrames*tlFps/clipFps)`
  - `shortBySec = (want - srcFrames)/clipFps`, rounded to 0.1
  - Throws `Error('OFFSET_PAST_END')` when `startFrame >= clipFrames`
- `pickTrack(tracks: Array<Array<{start: number, end: number}>>, recStart: number, recEnd: number) -> {trackIndex: number, needsNewTrack: boolean}`:
  - `tracks[0]` is track 1 and is never chosen.
  - Item ranges are `[start, end)` when `ITEM_END_EXCLUSIVE`.
  - `recEnd` is exclusive.

- [ ] **Step 1: Write the failing tests.** Use the measured constants in the expected values.
  - `markRange({video: {in: 100, out: 219}}).durationFrames === 120 - (MARK_OUT_INCLUSIVE ? 0 : 1)`
  - `markRange({video: {in: 100}}) === null`
  - `markRange({}) === null`
  - `mixed fps 24 tl / 30 clip`: `sourceRange({offsetSec: 2, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 3000})` → `startFrame` 60, `srcFrames` 150, `placedTlFrames` 120, `shortBySec` 0
  - `23.976 tl / 29.97 clip`: `durationTlFrames` 48 → `srcFrames` 60
  - `clip runs out`: `{offsetSec: 8, durationTlFrames: 120, tlFps: 24, clipFps: 30, clipFrames: 300}` → `srcFrames` 60, `placedTlFrames` 48, `shortBySec` 3
  - `offset past end throws`: `offsetSec` 10 with `clipFrames` 300 → throws `/OFFSET_PAST_END/`
  - `pickTrack`:
    - `[[{start: 0, end: 1000}]]`, range 100–200 → `{trackIndex: 2, needsNewTrack: true}`
    - `[[x], [{start: 50, end: 150}], []]` → `{trackIndex: 3, needsNewTrack: false}`
    - `[[x], [{start: 0, end: 100}]]`, range 100–200 → `{trackIndex: 2, needsNewTrack: false}` (touching isn't overlapping)
    - `[[]]` → `{trackIndex: 2, needsNewTrack: true}` (V1 is never used)
- [ ] **Step 2:** Run `node --test tests/timeline-math.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the three functions.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(core): timeline maths for marks, source range, track choice`.

---

### Task 5: Paths, settings and cache

**Files:**
- Create: `plugin/core/paths.js`, `plugin/core/settings.js`, `plugin/apps/clip-grabber/cache.js`
- Test: `tests/paths.test.js`, `tests/settings.test.js`, `tests/cache.test.js`

**Interfaces:** Produces:
- `sanitizeFilename(name: string) -> string`:
  - Replace `<>:"/\|?*` and control characters with a space, then collapse whitespace and trim.
  - Strip trailing dots and spaces.
  - Prefix `_` for reserved names (CON, PRN, AUX, NUL, COM1-9, LPT1-9).
  - Truncate to 120 characters.
  - An empty result becomes `'clip'`.
- `buildFilename(title, videoId, height) -> string`
- `resolveDestination({projectName, projectMediaLocation, override, globalRoot, binName}) -> string`. The subfolder name for case 2 is `binName`, default `'YouTube B-Roll'`.
- `createSettings(dir: string, defaults: object) -> {get(): Settings, update(patch): Settings, setProjectFolder(project: string, folder: string|null): Settings, addHistory(entry: HistoryEntry): Settings}`. It writes atomically (to `.tmp`, then rename).
- `DEFAULTS(documentsDir) -> {quality: 1080, globalRoot: <documentsDir>\Editing Suite\Downloads, projectFolders: {}, bringAudio: false, binName: 'YouTube B-Roll', watchClipboard: true, history: []}`
- `HistoryEntry = {videoId, url, title, channel, thumbnail, height, path, project, at: ISOString}`. History keeps the newest 200, newest first.
- `findCached(history, {videoId, height, destDir}, exists: (p) => boolean) -> {action: 'use', path} | {action: 'copy', from, to} | {action: 'download'}`

- [ ] **Step 1: Write the failing tests.**
  - `sanitizeFilename('What: is "this"? <ok>/\\|*') === 'What is this ok'`
  - `'CON'` → `'_CON'`
  - `'name...'` → `'name'`
  - 300 × `'a'` → length 120
  - `'🎬 Drone'` → kept as is
  - `buildFilename('Drone: Lisbon', 'abc123def45', 1080) === 'Drone Lisbon [abc123def45] 1080p.mp4'`
  - `resolveDestination`:
    - the override wins over everything
    - with `projectMediaLocation: 'D:\\Media'` → `'D:\\Media\\YouTube B-Roll'`
    - with no override or media location → `path.join(globalRoot, 'My Project')`
  - Settings:
    - A fresh dir returns the defaults.
    - `update({quality: 720})` persists in a new `createSettings` instance.
    - A corrupt JSON file → defaults are returned and `settings.json.bak` exists.
    - Adding 205 history entries leaves 200, with the newest first.
  - Cache:
    - Same folder + exists → `use`.
    - Another project's folder + exists → `{action: 'copy', from: 'D:\\p1\\x.mp4', to: 'D:\\p2\\x.mp4'}`.
    - The file is missing → `download`.
    - A different height → `download`.
- [ ] **Step 2:** Run `node --test tests/paths.test.js tests/settings.test.js tests/cache.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat: paths, settings store, download cache`.

---

### Task 6: Tools, processes and yt-dlp wrapper

**Files:**
- Create: `plugin/core/proc.js`, `plugin/core/tools.js`, `plugin/apps/clip-grabber/ytdlp.js`, `scripts/smoke-download.js`
- Test: `tests/ytdlp.test.js`, `tests/proc.test.js`

**Interfaces:**
- Consumes: `pickFormats` (Task 3) result fields `formatSpec` and `transcode`.
- Produces:
  - `run(cmd, args, {signal?, onLine?, cwd?}) -> Promise<{code, stdout, stderr}>`:
    - Spawns with `windowsHide: true`.
    - On `signal` abort it runs `taskkill /PID <pid> /T /F` and rejects with `Error('CANCELLED')`.
    - `onLine` gets each stdout line.
  - `locateTools({localBinDir}) -> Promise<{ytdlp: string|null, ffmpeg: string|null, node: string|null}>`. Looks in `localBinDir\yt-dlp.exe` first, then `where.exe`.
  - `installYtDlp(localBinDir) -> Promise<string>`. Downloads `https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe`, following redirects.
  - `updateYtDlp(ytdlpPath) -> Promise<string>`. Runs `-U` and returns stdout.
  - `detectEncoder(ffmpegPath) -> Promise<'hevc_nvenc'|'libx264'>`. Checks `-hide_banner -encoders`.
  - `PROGRESS_TEMPLATE = 'download:ES|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s'`
  - `buildProbeArgs(url, tools) -> string[]`
  - `buildDownloadArgs({url, formatSpec, tmpDir, baseName}, tools) -> string[]`
  - `buildTranscodeArgs(input, output, {video: boolean, audio: boolean, encoder}) -> string[]`
  - `parseProgressLine(line) -> {percent: number|null, speedBps: number|null, etaSec: number|null} | null`
  - `friendlyError(stderr: string) -> string`
  - `probe(url, tools, {signal}) -> Promise<info>`. Runs `-J`, parses stdout, and on failure throws `Error(friendlyError(stderr))`.
  - `download({url, formatSpec, transcode, destPath, tmpDir}, tools, {signal, onProgress, encoder}) -> Promise<string /*destPath*/>`:
    1. Run yt-dlp into `tmpDir`. Read the final path from `--print after_move:filepath`.
    2. If either transcode flag is set, run ffmpeg into `destPath`. Otherwise move the file to `destPath`.
    3. Always remove `tmpDir` in `finally`.
    4. `onProgress({phase: 'downloading'|'converting', percent, speedBps, etaSec})`.

- [ ] **Step 1: Write the failing tests.**
  - `parseProgressLine('ES|1048576|10485760|NA|524288|18')` → `{percent: 10, speedBps: 524288, etaSec: 18}`
  - With total `NA` and estimate `10485760` → percent 10
  - All `NA` → all null
  - `'[download] foo'` → null
  - `buildDownloadArgs({url: 'U', formatSpec: '137+140', tmpDir: 'T', baseName: 'B'}, {node: 'C:\\node.exe', ffmpeg: 'C:\\ff\\ffmpeg.exe'})`:
    - includes the adjacent pairs `['-f', '137+140']`, `['--merge-output-format', 'mp4']`, `['--js-runtimes', 'node:C:\\node.exe']`, `['--ffmpeg-location', 'C:\\ff']`, `['-o', path.join('T', 'B.%(ext)s')]`, `['--progress-template', PROGRESS_TEMPLATE]`
    - includes `'--no-playlist'` and `'--newline'`
    - the last arg is `'U'`
  - `buildTranscodeArgs('i.mp4', 'o.mp4', {video: true, audio: false, encoder: 'hevc_nvenc'})` includes `['-c:v', 'hevc_nvenc']` and `['-c:a', 'copy']`. With `audio: true`, it includes `['-c:a', 'aac']` and `['-b:a', '192k']`. With `video: false`, it includes `['-c:v', 'copy']`. The last arg is `'o.mp4'`, and `-y` is present.
  - `friendlyError`:
    - `'ERROR: [youtube] x: Video unavailable'` → `'This video is unavailable.'`
    - stderr containing `'Sign in to confirm'` → `'YouTube wants a sign-in for this video (age-restricted or bot check).'`
    - `'HTTP Error 403'` or `'Requested format is not available'` → a message ending `'Try "Update yt-dlp" in Settings.'`
    - otherwise → the last non-empty stderr line
  - `proc.test.js` — `cancel kills tree and removes tmp dir`:
    - Spawn `node -e` with a parent that spawns a child `node -e "setInterval(()=>{},1000)"` and prints the child's PID.
    - Abort the signal. Expect a rejection with `/CANCELLED/`, and expect `process.kill(childPid, 0)` to throw within 2s.
    - Separately, `download` with a fake `tools.ytdlp` pointing at a script that writes into `tmpDir` and then hangs → after abort, `tmpDir` doesn't exist.
- [ ] **Step 2:** Run `node --test tests/ytdlp.test.js tests/proc.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `proc.js`, `tools.js` and `ytdlp.js` to these signatures.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Real-world smoke test.**
  - Run `node scripts/smoke-download.js "https://www.youtube.com/watch?v=aqz-KE-bpKQ" 720`. This is Big Buck Bunny, CC-BY, so it's safe to use.
  - The script installs yt-dlp into the scratchpad if it's missing, probes, picks formats, downloads into the scratchpad and prints the final path.
  - Expected: an `.mp4` exists, and `ffprobe` shows `h264` or `av1` video and `aac` audio.
- [ ] **Step 6:** Commit: `feat(clip-grabber): yt-dlp/ffmpeg wrapper with progress, cancel, transcode`.

---

### Task 7: Job queue and grabber service

**Files:**
- Create: `plugin/apps/clip-grabber/queue.js`, `plugin/apps/clip-grabber/service.js`
- Test: `tests/queue.test.js`, `tests/service.test.js`

**Interfaces:**
- Consumes:
  - `download`, `probe` (Task 6)
  - `pickFormats` (Task 3)
  - `findCached` (Task 5), `resolveDestination`, `buildFilename`, `settings.addHistory` (Task 5)
  - bridge `importFile` / `placeClip` (Task 8). This task uses fakes for them.
- Produces:
  - `Job = {id, url, videoId, title, channel, thumbnail, quality, info, offsetSec, destDir, importToResolve: boolean, snapshot: {projectName, timelineId, timelineName, marks: {in, out, durationFrames}|null} | null}`
  - `JobState = {id, title, thumbnail, status: 'queued'|'downloading'|'converting'|'importing'|'done'|'error'|'cancelled', percent, speedBps, etaSec, message, result}`
  - `createQueue(runJob: (job, {signal, onProgress}) => Promise<result>) -> EventEmitter & {add(job): id, cancel(id), cancelAll(), activeCount(): number, list(): JobState[]}`. It emits `'update'` with `list()`. Jobs run one at a time in the order they were added.
  - `createGrabberService({settings, bridge, ytdlp, fs, tools, encoder}) -> {runJob(job, {signal, onProgress}): Promise<{path, placed: PlaceResult|null}>}`. The order is:
    1. `pickFormats` → `buildFilename` → `findCached`, then use, copy or download.
    2. If `importToResolve`: `bridge.importFile(path, {binName, comment: url})`, then `bridge.placeClip(item, snapshot, {bringAudio, offsetSec})` when `snapshot` exists.
    3. `settings.addHistory`.

- [ ] **Step 1: Write the failing tests.**
  - Queue, with a fake `runJob` that waits on a deferred:
    - Two added jobs run in order, and the second stays `queued` while the first is `downloading`.
    - `cancel` on a queued job → `cancelled`, and its `runJob` is never called.
    - `cancel` on the running job → its `signal.aborted === true`, and the state becomes `cancelled`.
    - A rejection becomes `{status: 'error', message: err.message}`.
    - `activeCount()` counts queued + running.
  - Service, with fakes:
    - A cache `use` hit means `ytdlp.download` is never called.
    - A cache `copy` hit calls `fs.copyFile(from, to)`.
    - With `importToResolve: false`, `bridge.importFile` is never called.
    - With a snapshot that has `marks: null`, the result is `placed: {placed: false, reason: 'NO_MARKS'}`.
    - `addHistory` is called once with `videoId`, `height`, `path` and `project`.
- [ ] **Step 2:** Run `node --test tests/queue.test.js tests/service.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the queue and the service.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(clip-grabber): download queue and grabber service`.

---

### Task 8: Resolve import and placement, IPC and close guard

**Files:**
- Modify: `plugin/core/resolve-bridge.js`, `plugin/main.js`, `plugin/preload.js`
- Create: `plugin/apps/clip-grabber/ipc.js`
- Test: `tests/resolve-bridge.test.js`, with fake promise-returning Resolve objects

**Interfaces:**
- Consumes: `markRange`, `sourceRange`, `pickTrack` (Task 4); the queue and service (Task 7); `tools` (Task 6); `settings` (Task 5).
- Produces:
  - `bridge.getContext()` now fills `marks` (via `markRange(timeline.GetMarkInOut())`) and `plannedTrack`. `plannedTrack` comes from `pickTrack` over `GetTrackCount('video')` and `GetItemListInTrack('video', i)` mapped to `{start: GetStart(), end: GetEnd()}`.
  - `bridge.importFile(path, {binName, comment}) -> Promise<MediaPoolItem>`:
    1. Find or create the bin under the root folder.
    2. Remember the current folder, `SetCurrentFolder(bin)`, run `ImportMedia([path])`, then restore the folder.
    3. `item.SetMetadata('Comments', comment)`.
  - `bridge.placeClip(item, snapshot, {bringAudio, offsetSec}) -> Promise<PlaceResult>`:
    - `PlaceResult = {placed: true, timelineName, trackIndex, shortBySec} | {placed: false, reason: 'NO_MARKS'|'TIMELINE_CHANGED'|'NO_TIMELINE'|'OFFSET_PAST_END'}`
    - `clipFps = parseFloat(item.GetClipProperty('FPS'))`, and `clipFrames` comes from `item.GetClipProperty('Frames')`.
    - Video: if `needsNewTrack`, run `AddTrack('video')`, then `AppendToTimeline([{mediaPoolItem: item, startFrame, endFrame, mediaType: 1, trackIndex, recordFrame: tlStart + marks.in}])`.
    - If `bringAudio`, do the same with `mediaType: 2` on `pickTrack` over the audio tracks.
  - IPC channels (`ipc.js`), exposed in preload as `window.suite`:
    - `grabber:probe(url)` → `{info, options: qualityOptions(info), normalized}`
    - `grabber:enqueue({url, quality, offsetSec, importToResolve})` → id. At this call, the main process does three things:
      - takes the snapshot from `bridge.getContext()`
      - computes `destDir` with `resolveDestination(context + settings)`
      - looks up `info` in a probe cache. `grabber:probe` stores results in a `Map` keyed by normalized URL, keeping the last 20. If the URL isn't in the cache, it probes again.
    - `grabber:cancel(id)`
    - `grabber:placeAgain(historyIndex)`, which re-imports or places from history using a fresh snapshot
    - event `grabber:jobs`
    - `resolve:context`
    - `settings:get` / `settings:update` / `settings:pickFolder` (`dialog.showOpenDialog`, `openDirectory`)
    - `tools:status`, `tools:installYtDlp`, `tools:updateYtDlp`
    - `shell:reveal(path)`, `clipboard:read`
  - Close guard in `main.js`:
    - On `close`, if `queue.activeCount() > 0`: `preventDefault`, then `dialog.showMessageBox` with the message `` `${n} downloads in progress — cancel and close?` `` and the buttons `['Cancel downloads and close', 'Keep open']`.
    - On confirm: `queue.cancelAll()`, wait for the queue to go idle (at most 5s), `CleanUp()`, then `app.quit()`.

- [ ] **Step 1: Write the failing tests** (bridge with fakes).
  - `placeClip`:
    - Current timeline ID `'B'` with snapshot `timelineId` `'A'` → `{placed: false, reason: 'TIMELINE_CHANGED'}`, and `AppendToTimeline` is not called.
    - Snapshot `marks: null` → `NO_MARKS`.
    - Matching timeline: V1 occupied, V2 free, `tlStart` 86400, marks `{in: 100, out: 219}` (or the measured equivalent), clip at 30fps with 3000 frames, timeline at 24fps, `offsetSec: 2`:
      - `AppendToTimeline` is called once with `[{mediaPoolItem: item, startFrame: 60, endFrame: <per constants>, mediaType: 1, trackIndex: 2, recordFrame: 86500}]`
      - `AddTrack` is not called
    - With every video track occupied, `AddTrack('video')` is called before `AppendToTimeline`, with `trackIndex` = old count + 1.
    - With `bringAudio`, a second append with `mediaType: 2` is made.
    - `offsetSec` past the end → `{placed: false, reason: 'OFFSET_PAST_END'}`.
  - `importFile`:
    - Creates the bin when it's missing and reuses it when it exists.
    - Restores the previous current folder.
    - Calls `SetMetadata('Comments', url)`.
- [ ] **Step 2:** Run `node --test tests/resolve-bridge.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the bridge methods, `ipc.js`, the preload API and the close guard.
- [ ] **Step 4:** Run `npm test`. Expected: all suites PASS.
- [ ] **Step 5: Manual check in Resolve,** using a temporary timeline and the Big Buck Bunny URL. Tell the user first. From the plugin window's DevTools console (`mainWindow.webContents.openDevTools()` behind `EDITING_SUITE_DEV=1`):
  1. With In/Out set over a section where V1 holds a clip, run `await suite.grabber.enqueue({url, quality: 720, offsetSec: 30, importToResolve: true})`. Expected: the clip lands on V2 at In with the marked length, and the `YouTube B-Roll` bin holds the full clip with the URL in Comments.
  2. Repeat the same call. Expected: the clip lands on V3.
  3. Switch timelines mid-download. Expected: the job ends with `reason: 'TIMELINE_CHANGED'`.
- [ ] **Step 6:** Commit: `feat: Resolve import/placement, IPC surface, close guard`.

---

### Task 9: Visual direction sign-off (user checkpoint)

**Files:** Create a mockup HTML page in the scratchpad and publish it as an Artifact. Create the final `plugin/ui/tokens.css` after approval.

- [ ] **Step 1: Build a static, clickable mockup** of the Clip Grabber screen, matching the spec's layout:
  - the rail
  - the URL field with a Paste chip
  - the preview card
  - the quality selector with "converts" hints
  - "Start at", "Save to"
  - the live In/Out status line
  - Download / Download & Import
  - a queue row with progress
  - the Recent strip
  - the setup card
  - the settings sheet

  Use a dark, quiet palette close to Resolve's UI with one accent colour, the system font (`"Segoe UI Variable", "Segoe UI", system-ui`), and no web fonts, because the plugin must work offline. Load the `artifact-design` skill first and publish with the Artifact tool.
- [ ] **Step 2: Wait for the user to approve or ask for changes.** Iterate until they approve. **Do not start Task 10 before approval.**
- [ ] **Step 3: Write `plugin/ui/tokens.css`** from the approved mockup: colours, radii, spacing scale, type scale and motion durations.
- [ ] **Step 4:** Commit: `design: approved visual tokens`.

---

### Task 10: Suite shell and Clip Grabber UI

**Files:**
- Create: `plugin/ui/shell.css`, `plugin/ui/shell.js`, `plugin/ui/apps/clip-grabber/view.js`, `plugin/ui/apps/clip-grabber/view.css`
- Modify: `plugin/ui/index.html`, `plugin/main.js` (load `ui/index.html`)

**Interfaces:**
- Consumes: the `window.suite` API (Task 8) and `tokens.css` (Task 9).
- Produces: `registerApp({id, name, icon, mount(el, suite) -> unmount})` in `shell.js`. Clip Grabber registers itself with `id: 'clip-grabber'`. New suite apps later add one `registerApp` call.

The view's behaviour, as in the spec:
- **Clipboard chip:** on window `focus`, if `settings.watchClipboard` is on, read the clipboard. If the text normalizes to a URL different from the current one, show the "Paste link" chip.
- **Probing:** pasting or entering a URL probes it, with a skeleton card while loading. A probe error is shown inline, with an "Update yt-dlp" action when the message suggests it.
- **Quality selector:** built from `options`. Unavailable options are disabled, and options that need a transcode show a small "converts" tag. It defaults to `settings.quality`, and a change is saved.
- **"Start at":** pre-filled from `normalized.startSec` and validated with the same rules as `parseTimeInput` (copied into the view). An invalid value turns the field red and disables the buttons.
- **"Save to":** shows the resolved folder, with **Change** (`settings:pickFolder` → `setProjectFolder`) and **Reveal**.
- **Status line:** polls `resolve.context()` every 1500 ms while the window is focused, and shows one of:
  - `Timeline In/Out 01:02:10:00 → 01:02:15:00 · 5.0s · will place on V2`
  - `No In/Out marks — will add to Media Pool only`
  - `Resolve not connected`

  Timecode is formatted from frames + fps; non-drop-frame is fine for display.
- **Buttons:** **Download** (`importToResolve: false`) and **Download & Import** (primary).
- **Queue rows:**
  - Show the thumbnail, title, a phase label and a progress bar, with speed/ETA while downloading and a cancel ×.
  - Done rows show a result chip: "Placed on V2", "In Media Pool", or "Timeline changed — Place on ‹name›" (a button).
- **Toasts:** shown for a short clip ("Clip ran out 3.0s early") and for errors.
- **Recent strip:** from `settings.history`. Click to re-import or place, and right-click to reveal the file.
- **Setup card:** replaces the main view when `tools:status` reports yt-dlp or ffmpeg missing. "Install yt-dlp" calls `tools:installYtDlp`. A missing ffmpeg shows the command `winget install Gyan.FFmpeg`.
- **Settings sheet:** default quality, global root folder, bin name, "Bring audio to timeline", "Watch clipboard", "Update yt-dlp" (shows the output), and the yt-dlp version.

- [ ] **Step 1: Implement** the shell and view. Set CSP in `index.html`: `default-src 'self'; img-src 'self' https://*.ytimg.com https://*.ggpht.com data:; style-src 'self'; script-src 'self'`.
- [ ] **Step 2: Check in Resolve.** Reopen the plugin window and go through the spec flow with the Big Buck Bunny URL:
  - paste chip → preview → quality list → Download & Import with marks → the clip lands → the Recent strip updates
  - the setup card appears if yt-dlp is temporarily renamed
  - closing during a download shows the guard dialog
- [ ] **Step 3:** Commit: `feat(ui): suite shell and Clip Grabber screen`.

---

### Task 11: End-to-end check and README

**Files:** Create `README.md`.

- [ ] **Step 1:** Run `npm test`. Expected: all PASS.
- [ ] **Step 2: Run this manual checklist in Resolve** and record the results in the README's "Verified" section:
  1. A `youtu.be` link with `?t=45`: "Start at" pre-fills `0:45`.
  2. 1080p, In/Out = 5s on a 24p timeline: the clip on V2 is exactly 5s, and the source starts at 0:45.
  3. A 2160p option that "converts" (VP9-only video): progress shows "Converting", and the output plays smoothly.
  4. A Shorts link: the quality shows 1080p.
  5. No marks: the clip is in the media pool only, with a toast.
  6. Two queued imports on the same marks: they land on V2 and V3.
  7. Cancel mid-download: no files are left in the destination.
  8. Change the folder for the project: the next download goes there, and another project still uses its own default.
  9. Re-import from Recent: no download (instant).
- [ ] **Step 3: Write the README** with install (`pwsh scripts/install.ps1`, then restart Resolve), use, settings, the folder rules, troubleshooting ("Update yt-dlp"), and the note on rights and credits from the spec.
- [ ] **Step 4:** Commit: `docs: README and verified checklist`.
