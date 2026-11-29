# Open Shelf Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Open Shelf, a second app in the Editing Suite that searches free music, SFX, stock video, stock images, GIFs and stickers across many sites, downloads them with their licence recorded, and places them into Resolve using per-kind duration rules. Under it sits a shared foundation used by every suite app: one bin tree, one tag system written to Resolve Keywords, and project or global folders.

**Architecture:** Open Shelf extends the existing plugin (`plugin/`).
- **Shared code first.** Paths, settings, library, the bridge's bin tree, Keywords sync and the old-bin move all change once, then Clip Grabber switches over to them.
- **Main process, under `plugin/apps/open-shelf/`:**
  - one source adapter per site, behind a common interface;
  - an aggregator that interleaves and pages the adapters' results;
  - a download service with ffmpeg conversions;
  - a browser panel for sites without an API;
  - a placer that drives a new bridge call, `placeMedia`.
- **Renderer:** a new rail app reusing Clip Grabber's player, plus an audio player. A mockup gate sits before any UI work.

**Tech Stack:**
- Electron 36 (provided by Resolve), CommonJS, no npm runtime dependencies.
- Tests: `node --test` on system Node v25. The code must also run on Electron's Node 22.
- Global `fetch`, ffmpeg 8.1.1, the existing yt-dlp, and the DaVinci Resolve 21.1 promise scripting API.

**Spec:** `docs/superpowers/specs/2026-11-29-open-shelf-design.md` (approved). The Clip Grabber v2 spec, `docs/superpowers/specs/2026-11-17-clip-grabber-v2-design.md`, still governs everything this one doesn't change.

## Global Constraints

- **Platform:** Windows 11, DaVinci Resolve Studio 21.1, a Workflow Integration plugin.
- **Electron security:**
  - The renderer runs with `sandbox` and `contextIsolation` on and `nodeIntegration` off, and uses only `window.suite`.
  - Every IPC handler goes through `guardIpcMain` (sender = `ui/index.html`).
  - No `innerHTML` with untrusted data.
  - URLs coming from the renderer are never fetched. The renderer refers to results by the ids the main process handed out.
- **CSP:** the existing policy, plus each enabled adapter's `previewHosts` in `img-src` and `media-src`, listed by exact host and never as `https:`. A test keeps `index.html` equal to the union of the adapters' `previewHosts`.
- **Resolve test operations:** run only in the Resolve project named **"Editing Suite"**. Create temporary items there and delete them afterwards. Never open, read or change the project "CTI Lawyers - 15112026".
- **Bin tree:**
  - `Editing Suite/Clip Grabber`
  - `Editing Suite/Open Shelf/{Music, SFX, Videos, Images, GIFs, Stickers}`
- **Categories:** ids `broll`, `music`, `sfx`, `video`, `image`, `gif`, `sticker`.

  | Category | Bin and folder | Default tags | Clip colour | Shown as |
  |---|---|---|---|---|
  | `broll` | Clip Grabber | `B-roll` | Orange | B-roll |
  | `music` | Music | `BGM` | Teal | Music |
  | `sfx` | SFX | `SFX` | Blue | SFX |
  | `video` | Videos | `Stock Video` | Purple | Videos |
  | `image` | Images | `Stock Image` | Lime | Images |
  | `gif` | GIFs | `GIF` | Pink | GIFs |
  | `sticker` | Stickers | `Sticker` | Pink | Stickers |

  - The default tags are the settings key `categoryTags`.
  - Clip colours: `broll` uses the existing `clipColor` setting (whose `enabled` flag covers every category). The others use `categoryColors`.
  - Clip Grabber's category is shown as "Clip Grabber" in bins, folders and the rail, and as "B-roll" in the Library's Type filter.
- **Folders:**
  - `projectBase` is:
    - the per-project override (the **Change** button), as it is;
    - otherwise `<project media location>\<project>`;
    - otherwise `<globalRoot>\<project>`.
  - The global base is `sharedRoot`, default `Documents\Editing Suite\Shared`.
  - Files go to `<base>\Clip Grabber\` and `<base>\Open Shelf\<Folder>\`, and `credits.txt` sits in `<base>`. Existing files never move.
- **New settings defaults:**
  - `saveTo: 'project'`
  - `sharedRoot`: as above
  - `imageDurationSec: 5`
  - `audioFades: {music: {in: 0, out: 1}, sfx: {in: 0, out: 0}}`, in seconds
  - `hideNonCommercial: false`
  - `tags`: the 7 defaults above
  - `sources: {}` (per source `{enabled}`)
  - `legacyBin: {name: <old binName or 'YouTube B-Roll'>, declined: [], done: []}`
- **Retired settings:** `binName` is no longer editable; it is migrated into `legacyBin.name`. `defaultTags` is migrated into `categoryTags.broll`, as `['B-roll', ...old defaultTags]`, de-duplicated.
- **Licence badges:**
  - `free` means no credit needed.
  - `credit` means credit required.
  - `nc` means non-commercial, no-derivatives, Standard YouTube, or unknown.

  Marker colours: `nc` = `Red`, `credit` = `Yellow`, `free` = `creditMarker.color`. Markers for `credit` and `nc` items can't be switched off. `free` markers follow `creditMarker.enabled`.
- **Marker:** `AddMarker(0, color, title, note, 1, 'editingsuite:' + entryKey)`, where the note is `Licence · Creator · Source URL · Credit line`, with empty parts skipped. The Comments field gets the same note.
- **Duration rules (spec goal 15):**
  - **Image:** `imageDurationSec`, or exactly the slot.
  - **Video, GIF, sticker:** source length or the player In/Out, or exactly the slot. A clip that runs out repeats from source frame 0, one timeline item per piece, the last one trimmed.
  - **Audio:** the same, except it repeats only when `loop` is on. Otherwise it ends early with a note. The fade-in goes on the first piece and the fade-out on the last.
- **Tracks:**
  - Video and image: `pickTrack` (lowest free ≥ 2).
  - GIF and sticker: `pickTopTrack`, above every track busy in the range.
  - Audio: `pickTrack` on audio tracks.
  - Track 1 is never used.
- **Scaling:**
  - Video, image and opaque GIF follow the `scaling` setting.
  - Stickers and alpha GIFs use the "Crop" scaling constant, measured in Task 1.
- **Never overwrite files.** Downloads go through `.part` + `copyNoOverwrite`. Filenames are `<sanitizeFilename(title)> [<source>-<sourceId>].<ext>`.
- **Keys** are stored only through `core/secrets.js` (Electron `safeStorage`), never in `settings.json`, logs or IPC replies. Replies say only `hasKey: true/false`.
- **Commits:** on `main`, never pushed. Each message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A source fails while others work** (HTTP 429, 401, timeout, malformed JSON, zero results). The grid keeps the other sources' results, that source's chip shows its reason ("Rate limited — try again in a minute", "Key rejected", "No results"), and paging continues for the rest. Pinned in Task 7 (`aggregator keeps other sources when one fails`, `aggregator stops paging an exhausted source only`).
2. **Loops at mismatched frame rates.** A 2 s 30 fps clip filling a 150-frame slot on a 23.976 timeline must leave no gap and no overlap, and must never go past Out. Pinned in Task 13 (`loopPieces fills slot exactly across rates`, `loopPieces pieces are contiguous`).
3. **Browser-panel downloads of the wrong thing**: an `.exe`, `.zip` or `.html`, a file from a host off the allow-list, or a file over 2 GB. These are rejected with a toast and nothing is filed. Pinned in Task 12 (`rejects non-media and off-list downloads`).
4. **GIFs whose transparency starts after the first frame**, or opaque GIFs whose decoder still reports a `bgra` pixel format. Alpha detection measures real alpha across every frame, not the pixel format. Pinned in Task 11 (`detectAlpha reads signalstats YMIN across frames`).
5. **CC-BY-ND and unknown licences** get the red `nc` badge with their own wording ("No changes allowed", "Licence unclear") and are hidden by `hideNonCommercial`. Pinned in Task 6 (`classify ND and unknown as nc with own label`).

---

### Task 1: Resolve facts for Open Shelf (live checks)

**Files:**
- Create `docs/superpowers/notes/2026-11-29-open-shelf-resolve-facts.md`.
- Create `scripts/make-test-media.js`. It builds the test files below with ffmpeg into the scratch folder it's given.

The controller does this task, using the DaVinci Resolve MCP `run_script`, in the project "Editing Suite" only.

**Interfaces:** Produces a facts file that later tasks cite by heading. Each heading gives a measured value, or "NOT SUPPORTED" plus the fallback this plan names.

- [ ] **Step 1:** Write `scripts/make-test-media.js <outDir>`, which makes these files with ffmpeg:
  - `still.png` (1920×1080)
  - `tone-3s.wav` (48 kHz)
  - `tone-3s.mp3`
  - `alpha-2s.mov` (ProRes 4444, `yuva444p10le`, a 400×400 red square on a transparent background, 30 fps, 60 frames)
  - `clip-2s-30.mp4` (60 frames)
  - `anim.gif` (transparent from frame 10 on)
  - `lottie.json` (a minimal valid Lottie: 1 shape layer, 60 frames at 30 fps)

  Run it into the session scratchpad.
- [ ] **Step 2:** In "Editing Suite", create a temporary timeline `tmp-os-30` (30 fps, 1920×1080). Measure each item below and write it into the facts file under its heading:
  1. **Nested bins:** `AddSubFolder(root, 'Editing Suite')`, then `AddSubFolder(that, 'Open Shelf')`, then `GetSubFolderList` round-trips.
  2. **MoveClips:** importing into bin A, then `MoveClips([item], B)` moves it.
  3. **Keywords:** `SetMetadata('Keywords', 'SFX,whoosh')` versus `'SFX, whoosh'`. Record what `GetMetadata('Keywords')` returns and what the Metadata panel shows as separate keywords. Record the separator to use.
  4. **Still append:** import `still.png`. Record its `GetClipProperty('FPS')` and `GetClipProperty('Frames')`. Then `AppendToTimeline([{mediaPoolItem, startFrame: 0, endFrame: 150, trackIndex: 2, recordFrame}])`, read `GetDuration()`, and repeat with `endFrame` 75. Record the unit (timeline frames or not) and any cap.
  5. **Audio-only append:** import `tone-3s.wav`. Record `FPS` and `Frames`, then append `{startFrame: 0, endFrame: 45, mediaType: 2, trackIndex: 2}`. Record `GetDuration()` and the units. Repeat on a 23.976 timeline (`tmp-os-23976`).
  6. **SetFades:** on that audio item, `SetFades({FadeIn: 15, FadeOut: 30})`, then `GetFades()`. Also try it on a video item.
  7. **Back-to-back appends:** append `clip-2s-30.mp4` 3 times at `recordFrame` r, r+60 and r+120 on one track, in one `AppendToTimeline` call with 3 clipInfos and again as 3 separate calls. Record the `GetStart`/`GetEnd` of each and any gap or overlap.
  8. **Crop scaling:** print `resolve.SCALE_CROP` (or the 21.1 name for "Crop"). Then `SetProperty('Scaling', value)` and `GetProperty('Scaling')`.
  9. **ProRes 4444 alpha:** put `alpha-2s.mov` on V3 over `clip-2s-30.mp4` on V2, render a single frame with `ExportCurrentFrameAsStill` (or the 21.1 equivalent), and check that the background shows around the square. Record whether the composite mode or an alpha setting is needed (`GetClipProperty('Alpha mode')`).
  10. **Lottie import:** `ImportMedia([lottie.json])`. Record whether it imports, its `Type`, `FPS` and `Frames`, and whether `AppendToTimeline` places it. If it doesn't import, record "NOT SUPPORTED → render to ProRes 4444 (Task 11 fallback)".
  11. **Animated GIF import:** `ImportMedia([anim.gif])`. Record whether it imports and whether its alpha shows. This is informational, since Task 11 always converts.
- [ ] **Step 3:** Delete the temporary timelines, clips and bins, and check the project matches its starting state (the timelines and bins listed before Step 2).
- [ ] **Step 4:** Commit with the message `docs: Resolve facts for Open Shelf`.

---

### Task 2: Paths and settings for the shared foundation

**Files:**
- Modify `plugin/core/paths.js` and `plugin/core/settings.js`.
- Create `plugin/core/settings-validators.js`, moving `SETTINGS_VALIDATORS` and `validateSettingsPatch` out of `plugin/apps/clip-grabber/ipc.js`, with the colour lists. Modify that ipc file to import them.
- Tests: `tests/paths.test.js`, `tests/settings.test.js`, `tests/settings-validators.test.js` (new). Move the existing validator tests over from `tests/ipc.test.js`.

**Interfaces.** Produces:
- `CATEGORIES`: a frozen object in `plugin/core/categories.js` (new). Each entry is `{id, app: 'clip-grabber'|'open-shelf', folder, bin, label}`, with the values from Global Constraints.
- `projectBase({projectName, projectMediaLocation, override, globalRoot}) -> string`
- `suiteFolder(base, categoryId) -> string`: `<base>\Clip Grabber` or `<base>\Open Shelf\<folder>`.
- `binPath(categoryId) -> string[]`, e.g. `['Editing Suite', 'Open Shelf', 'SFX']`.
- `buildShelfFilename(title, source, sourceId, ext) -> string`
- `resolveDestination` stays, now defined as `suiteFolder(projectBase(...), 'broll')` for project saves.
- The settings defaults and migrations listed in Global Constraints. `normalize` migrates `binName → legacyBin.name` and `defaultTags → categoryTags.broll` exactly once, guarded by the absence of `legacyBin`.
- New validators:

  | Setting | Accepts |
  |---|---|
  | `saveTo` | `'project'` or `'global'` |
  | `sharedRoot` | an absolute path, not UNC |
  | `imageDurationSec` | 0.1 to 3600 |
  | `audioFades` | each value 0 to 30 |
  | `hideNonCommercial` | boolean |
  | `tags` | `normalizeTags`, max 200 |
  | `categoryTags` | every category id present, each passing `normalizeTags` |
  | `categoryColors` | the 6 Open Shelf ids, from `CLIP_COLORS` |
  | `sources` | known adapter ids → `{enabled: boolean}` |

  The `binName` and `defaultTags` validators are removed.
- `renameTag(settings, library, from, to)` in `plugin/core/tags.js` (new). It rewrites `settings.tags`, `categoryTags` and every library entry that has the tag. Removing a tag from `tags` touches nothing else.

- [ ] **Step 1: Write the failing tests.**
  - `projectBase`: override `'E:\\'` → `'E:\\'`; media location `'D:\\Media'` with project `'P'` → `'D:\\Media\\P'`; neither → `'<globalRoot>\\P'`; no project → `'<globalRoot>\\No Project'`.
  - `suiteFolder('E:\\', 'broll')` → `'E:\\Clip Grabber'`; `suiteFolder('E:\\', 'gif')` → `'E:\\Open Shelf\\GIFs'`.
  - `binPath('sfx')` → `['Editing Suite', 'Open Shelf', 'SFX']`.
  - `buildShelfFilename('Whoosh: big/fast', 'freesound', '123', 'wav')` → `'Whoosh big fast [freesound-123].wav'`.
  - Settings migration: `{binName: 'My Bin', defaultTags: ['x']}` → `legacyBin.name === 'My Bin'`, `categoryTags.broll` deep-equals `['B-roll', 'x']`, and no `binName` or `defaultTags` key. A second `load()` doesn't re-run the migration.
  - Validators: `imageDurationSec: 0` throws `Invalid setting: imageDurationSec`; `categoryColors.music: 'Red'` throws (not a clip colour); `saveTo: 'global'` passes.
  - `renameTag('SFX', 'Sound FX')` changes the library entries tagged `SFX` and `categoryTags.sfx`, and leaves the others alone.
- [ ] **Step 2:** Run `node --test tests/paths.test.js tests/settings.test.js tests/settings-validators.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement the interfaces above.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit with the message `feat(core): suite categories, folder layout and settings migration`.

---

### Task 3: Library schema for every suite app

**Files:** Modify `plugin/core/library.js` and `plugin/apps/clip-grabber/library-ipc.js` (`cleanFilters`). Tests: `tests/library.test.js`, `tests/ipc.test.js` (the library filter cases).

**Interfaces.** Produces:
- New persisted `FIELDS`:
  - `app`
  - `kind`
  - `source`
  - `sourceId`
  - `rendition`
  - `sourceUrl`
  - `creator`
  - `licence` (`{code, name, url, creditRequired, commercialOk, derivativesOk, creditLine}` or null)
  - `hasAlpha`
  - `width`
  - `location` (`'project'` or `'global'`)
  - `suiteTagHistory` (string[])
- On read, an entry missing `app` gets `app: 'clip-grabber', kind: 'broll', location: 'project'`.
- `entryKey(entry) -> string`: `videoId-height` for Clip Grabber entries, `source-sourceId-rendition` otherwise.
- `list()` gains the filters `kind` (string) and `badge` (`'free' | 'credit' | 'nc' | 'unknown'`). It imports `classify` from Task 6 lazily; until then `badge` filters on `licence == null` → `'unknown'`. Add the classify call when Task 6 lands, in Task 6's Step 3.
- `findBySource(source, sourceId, rendition) -> Entry[]`
- `migrateBrollTag()`: once, guarded by the setting `tagsMigrated` set by the caller. It adds `B-roll` to every `kind: 'broll'` entry that lacks it.
- `noteSuiteTags(id, tags)`: adds `tags` to `suiteTagHistory` (de-duplicated, max 100).
- `cleanFilters` passes `kind` (one of the category ids) and `badge`.

- [ ] **Step 1: Write the failing tests.**
  - An old entry without `app` reads back as `{app: 'clip-grabber', kind: 'broll', location: 'project'}`.
  - `entryKey` gives `'abc-1080'` for a Clip Grabber entry and `'pexels-9-hd'` for an Open Shelf one.
  - `list({kind: 'sfx'})` returns only SFX entries.
  - `findBySource('pexels', '9', 'hd')` returns the match.
  - `migrateBrollTag` adds `B-roll` once and keeps existing tags.
  - `noteSuiteTags` de-duplicates.
  - `cleanFilters({kind: 'bogus'})` drops `kind`.
- [ ] **Step 2:** Run `node --test tests/library.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(core): library entries for every suite app`.

---

### Task 4: Bridge: bin tree, Keywords sync, old-bin move

**Files:** Modify `plugin/core/resolve-bridge.js`. Test: `tests/resolve-bridge.test.js`.

**Interfaces.** Consumes the facts file's **Nested bins**, **MoveClips** and **Keywords** headings. Produces:
- `importFile(filePath, {binPath: string[], comment?: string, keywords?: {add: string[], owned: string[]}})`. It replaces the `binName` option. `findBinPath` creates each missing level with `AddSubFolder`, and also matches an existing bin by exact name.
- `syncKeywords(item, {add, owned}) -> Promise<boolean>`. It reads `GetMetadata('Keywords')`, splits on the measured separator, and keeps every keyword not in `owned` (compared case-insensitively). Then it appends each tag in `add` that's missing, and writes the result back with the measured separator. Returns false on failure.
- `findClipsUnder(binPath) -> Promise<Array<{item, filePath}>>`: recursive.
- `legacyBinState(name) -> Promise<{exists: boolean, clipCount: number}>`: a top-level bin of that name.
- `moveLegacyBin(name) -> Promise<{moved: number}>`: moves the top-level clips of that bin into `['Editing Suite', 'Clip Grabber']` with `MoveClips`. It leaves the old bin and any sub-bins in place.

- [ ] **Step 1: Write the failing tests**, using the existing promise fakes:
  - Importing with `binPath ['Editing Suite', 'Open Shelf', 'SFX']` into an empty root calls `AddSubFolder` 3 times, in order. A second import reuses all three.
  - `syncKeywords` with existing `'client, SFX, old'`, `owned ['SFX', 'old']` and `add ['SFX', 'whoosh']` writes `'client, SFX, whoosh'`, using the measured separator.
  - `legacyBinState('YouTube B-Roll')` reports `{exists: true, clipCount: 2}`.
  - `moveLegacyBin` calls `MoveClips` with those 2 clips and the target folder.
  - A rejected `SetMetadata` makes `syncKeywords` resolve false without throwing.
- [ ] **Step 2:** Run `node --test tests/resolve-bridge.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(core): bin tree, Keywords sync and old-bin move in the bridge`.

---

### Task 5: Clip Grabber moves onto the foundation

**Files:**
- Modify `plugin/apps/clip-grabber/ipc.js` (destinations, `INFO_FIELDS` + `license`, download `location`, bins IPC), `service.js` (library fields, tags, licence), `placer.js` (bin path, keywords, licence note, global entries used in place) and `plugin/main.js` (migrations at startup, Keywords sync on project change).
- Create `plugin/core/youtube-licence.js` and `plugin/core/keyword-sync.js`.
- Tests: `tests/ipc.test.js`, `tests/service.test.js`, `tests/placer.test.js`, `tests/youtube-licence.test.js`, `tests/keyword-sync.test.js`.

**Interfaces.** Consumes Tasks 2–4. Produces:
- `youtubeLicence(info.license) -> Licence`:
  - Any value containing `Creative Commons` → `{code: 'youtube-cc-by', name: 'Creative Commons Attribution (YouTube)', url: 'https://creativecommons.org/licenses/by/3.0/', creditRequired: true, commercialOk: true, derivativesOk: true}`.
  - Anything else → `{code: 'youtube-standard', name: 'Standard YouTube License', url: 'https://www.youtube.com/static?template=terms', creditRequired: false, commercialOk: false, derivativesOk: false}`.
- `grabber:download` accepts `location: 'project' | 'global'`, defaulting to `settings.saveTo`. The destination is `suiteFolder(location === 'global' ? sharedRoot : projectBase(...), 'broll')`. The job carries `location`, and the entry stores it.
- The placer:
  - Skips the cross-project copy when `entry.location === 'global'`.
  - Imports with `binPath('broll')` and comment `` `${entry.url}\n${licence.name}` ``.
  - Calls `syncKeywords(item, {add: entry.tags, owned: entry.suiteTagHistory ∪ entry.tags})`, then `library.noteSuiteTags`.
  - Adds the licence name as the last line of the marker note. Clip Grabber's marker rules otherwise don't change.
- `createKeywordSync({bridge, library, getProjectName})` returns `{syncOpenProject(): Promise<{updated}>, syncEntry(entryId): Promise<boolean>}`.
  - `syncOpenProject` walks `findClipsUnder(['Editing Suite'])` and updates each clip whose `File Path` matches a library entry.
  - `main.js` calls it once per project name per session, when the context's `projectName` changes. `library:setTags` calls `syncEntry` for the open project.
- IPC:
  - `bins:legacyState() -> {name, exists, clipCount, asked: boolean}`. `asked` is true when the project is in `declined` or `done`.
  - `bins:moveLegacy() -> {moved}`, which also adds the project to `legacyBin.done`.
  - `bins:declineLegacy()`, which adds it to `declined`.
  - Preload exposes `suite.bins.{legacyState, moveLegacy, declineLegacy}`.
- Startup (`main.js`): run `library.migrateBrollTag()` once (`tagsMigrated`).

- [ ] **Step 1: Write the failing tests.**
  - `youtubeLicence('Creative Commons Attribution license (reuse allowed)').code === 'youtube-cc-by'`; `youtubeLicence(undefined).code === 'youtube-standard'`.
  - A download with `location: 'global'` sets `destDir` to `'<sharedRoot>\\Clip Grabber'`. Without `location` it uses `saveTo`.
  - Placing a global entry from another project doesn't call `copyFile` and imports the original path.
  - Placing calls `importFile` with `binPath ['Editing Suite', 'Clip Grabber']` and then `syncKeywords` with `add: ['B-roll']`.
  - `bins:declineLegacy` then `bins:legacyState` reports `asked: true`.
  - `syncOpenProject` updates only clips whose path is in the library.
  - Existing placer tests still pass, with the bin assertions updated.
- [ ] **Step 2:** Run the listed test files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(clip-grabber): suite bins, tags, global folder and YouTube licence`.

---

### Task 6: Licence model

**Files:** Create `plugin/apps/open-shelf/licence.js` (UMD-lite like `timeline-math.js`, so the renderer can load it). Modify `plugin/core/library.js` (the `badge` filter now uses `classify`). Test: `tests/licence.test.js`.

**Interfaces.** Produces:
- `Licence = {code, name, url, creditRequired, commercialOk, derivativesOk, creditLine?}`
- `fromCc(urlOrCode, version?) -> Licence`. It parses `creativecommons.org/licenses/<by|by-sa|by-nc|by-nd|by-nc-sa|by-nc-nd>/<v>`, `publicdomain/zero` (→ `cc0`) and `publicdomain/mark` (→ `pdm`), and Openverse's codes (`cc0`, `pdm`, `by`, `by-sa`, `by-nc`, `by-nd`, `by-nc-sa`, `by-nc-nd`, `sampling+`, `nc-sampling+`).
- `named(code) -> Licence` for the fixed codes:

  | Code | Name | URL | Credit | Commercial | Derivatives |
  |---|---|---|---|---|---|
  | `pexels` | Pexels License | `https://www.pexels.com/license/` | false | true | true |
  | `pixabay` | Pixabay Content License | `https://pixabay.com/service/license-summary/` | false | true | true |
  | `lottie-simple` | Lottie Simple License | `https://lottiefiles.com/page/license` | false | true | true |
  | `giphy` | GIPHY (non-commercial only) | `https://support.giphy.com/hc/en-us/articles/360020027752` | false | false | false |
  | `tenor` | Tenor (non-commercial only) | `https://tenor.com/legal-terms` | false | false | false |
  | `nasa` | NASA media (public domain, see guidelines) | `https://www.nasa.gov/nasa-brand-center/images-and-media/` | false | true | true |
  | `unknown` | Licence unclear | — | — | false | false |
- `classify(licence) -> {badge: 'free'|'credit'|'nc', label}`:
  - `!commercialOk` → `nc` with label "Non-commercial only". A no-derivatives licence instead gets "No changes allowed", and `unknown` gets "Licence unclear".
  - otherwise `creditRequired` → `credit` / "Credit required";
  - otherwise `free` / "No credit needed".
- `creditLine({title, creator, sourceName, licence, sourceUrl}) -> string`: `` `"${title}" by ${creator} (${sourceName}) — ${licence.name} ${licence.url}` ``, dropping empty parts. Returns `''` when `licence.creditRequired` is false. A CC-BY-NC item is `nc` and still gets a line.
- `markerFor({licence, creditMarker}) -> {color, forced: boolean} | null`: `nc` → `{color: 'Red', forced: true}`; `credit` → `{color: 'Yellow', forced: true}`; `free` → `creditMarker.enabled ? {color: creditMarker.color, forced: false} : null`.
- `noteFor(entry) -> string`: `Licence · Creator · Source URL · Credit line`, joined with `' · '`, empty parts skipped.

- [ ] **Step 1: Write the failing tests.**
  - `fromCc('https://creativecommons.org/licenses/by-nc/4.0/')` gives `{code: 'cc-by-nc', commercialOk: false, creditRequired: true}`.
  - `fromCc('cc0').creditRequired === false`.
  - classify ND and unknown as `nc`, each with its own label: `cc-by-nd` → `{badge: 'nc', label: 'No changes allowed'}` and `unknown` → `{badge: 'nc', label: 'Licence unclear'}`.
  - `pexels` → `free`.
  - `markerFor` on `cc-by` → `{color: 'Yellow', forced: true}`, even with `creditMarker.enabled: false`.
  - `creditLine` on a `pixabay` item → `''`.
  - `noteFor` skips empty parts.
  - The library `badge: 'nc'` filter returns the GIPHY entry.
- [ ] **Step 2:** Run `node --test tests/licence.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement, and switch the library's `badge` filter to `classify`.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(open-shelf): licence model`.

---

### Task 7: HTTP, keys and the search aggregator

**Files:**
- Create:
  - `plugin/apps/open-shelf/http.js`
  - `plugin/core/secrets.js`
  - `plugin/apps/open-shelf/sources/index.js` (the registry, empty until Task 8)
  - `plugin/apps/open-shelf/aggregator.js`
- Tests: `tests/os-http.test.js`, `tests/secrets.test.js`, `tests/aggregator.test.js`.

**Interfaces.** Produces:
- `createHttp({fetch, now, ttlMs = 24 * 3600e3, timeoutMs = 15000, userAgent = 'EditingSuite/1.0 (DaVinci Resolve workflow plugin)'})` returns `{getJson(url, {headers, cache: boolean}), postForm(url, fields, {headers})}`.
  - The cache is an in-memory LRU of 500 entries keyed by URL.
  - Errors carry a `.code` from the table below.

  | Code | Cause |
  |---|---|
  | `RATE_LIMITED` | HTTP 429. Also carries `.retryAfterSec` from `Retry-After`, default 60. |
  | `KEY_REJECTED` | HTTP 401 or 403 |
  | `NOT_FOUND` | HTTP 404 |
  | `HTTP_<status>` | any other non-2xx status |
  | `TIMEOUT` | no answer within `timeoutMs` |
  | `BAD_JSON` | a body that isn't valid JSON |
- `createSecrets({safeStorage, file})` returns `{set(sourceId, field, value), get(sourceId, field), has(sourceId, field), clear(sourceId)}`.
  - Stored as base64 ciphertext in `%APPDATA%\EditingSuite\secrets.json`.
  - `set` throws `Error('Encryption unavailable')` when `safeStorage.isEncryptionAvailable()` is false.
- Adapter interface, which every `sources/*.js` exports:

  ```js
  {
    id, name, categories: ['video', 'image', ...], keyFields: [] | ['apiKey'] | ['clientId', 'clientSecret'],
    keyUrl, previewHosts: ['images.pexels.com', ...], attribution: null | 'Powered by GIPHY',
    async search({ query, category, page, filters, secrets, http }) // -> { items: Result[], hasMore }
  }
  ```

  ```
  Result = { source, sourceId, category, title, creator, creatorUrl, sourceUrl, thumbnail,
             preview: { kind: 'video'|'audio'|'image', url } | null,
             waveform: { kind: 'image', url } | { kind: 'peaks', peaks: number[] } | { kind: 'lazy' } | null,
             duration, width, height, licence: Licence, renditions: Rendition[] }
  Rendition = { id, label, url, ext, width, height, fps, sizeBytes, auth: null | 'freesound' }
  ```
- `createAggregator({sources, http, secrets, settings})` returns `{search({query, category, sourceIds, filters, cursor}) -> {items, cursor, status}, result(resultId)}`.
  - `status` is `{[sourceId]: 'ok' | 'exhausted' | {error: code, message, retryAfterSec}}`.
  - Results are interleaved round-robin in source order, 30 per call.
  - A source that errors is skipped for that call and keeps its page.
  - `resultId` is `` `${source}:${sourceId}` ``, cached in an LRU of 3000 results. `result(resultId)` returns the cached Result, or null.
  - Filters:
    - `badge` (`hideNonCommercial` drops `nc`)
    - `minSec` / `maxSec`
    - `orientation` (`'landscape' | 'portrait' | 'square'`)

    Filters are applied after the adapter's own filtering. Adapters receive them too, to filter server-side where they can.
  - Duplicate `resultId`s are dropped.
  - Sources without required keys are skipped with status `{error: 'NO_KEY', message: 'Add a key in Settings'}`.
- Messages for each code:

  | Code | Message |
  |---|---|
  | `RATE_LIMITED` | "Rate limited — try again in a minute" |
  | `KEY_REJECTED` | "Key rejected" |
  | `TIMEOUT` | "Took too long" |
  | anything else | "Couldn't reach <name>" |

- [ ] **Step 1: Write the failing tests**, using fake adapters and a fake `fetch`:
  - `getJson` answers from the cache within 24 h and refetches after.
  - 429 with `Retry-After: 30` gives `RATE_LIMITED`, `retryAfterSec` 30.
  - **aggregator keeps other sources when one fails:** A throws `RATE_LIMITED`, B returns 3 items → 3 items, `status.A.error === 'RATE_LIMITED'`.
  - **aggregator stops paging an exhausted source only:** A has `hasMore: false` after page 1, B continues → the next call asks only B for page 2.
  - Interleaving A1 B1 A2 B2.
  - `hideNonCommercial` drops `nc` results.
  - A missing key → `NO_KEY` without calling the adapter.
  - `result('a:1')` returns the cached item.
  - `secrets.set` throws when encryption is unavailable, and never writes plain text (the file content doesn't contain the value).
- [ ] **Step 2:** Run the three test files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(open-shelf): http cache, encrypted keys and search aggregator`.

---

### Task 8: Adapters: Pexels, Pixabay, Openverse, Wikimedia Commons

**Files:**
- Create `plugin/apps/open-shelf/sources/{pexels,pixabay,openverse,wikimedia}.js` and register them in `sources/index.js`.
- Tests: `tests/sources-a.test.js`, with JSON fixtures in `tests/fixtures/sources/`, written from each API's documented response shape (cite the docs URL in a comment at the top of each fixture's test).

**Interfaces.** Consumes the Task 7 adapter interface and Task 6 `fromCc` / `named`.

**Pexels** (`keyFields ['apiKey']`, header `Authorization: <key>`, `keyUrl https://www.pexels.com/api/`):
- Endpoints:
  - `video` → `https://api.pexels.com/videos/search?query=&page=&per_page=30&orientation=`
  - `image` → `https://api.pexels.com/v1/search?...`
- Renditions:
  - Videos: one per `video_files` entry, `{id: String(f.id), label: '<w>×<h> · <fps> fps', ext: 'mp4'}`, sorted by height, highest first.
  - Photos: `original`, `large2x`, `large` from `src`.
- Licence `named('pexels')`; creator `user.name` / `photographer`.
- `previewHosts`: `images.pexels.com`, `videos.pexels.com`.

**Pixabay** (`keyFields ['apiKey']`, query param `key`, `keyUrl https://pixabay.com/api/docs/`):
- Endpoints:
  - `image` → `https://pixabay.com/api/?key=&q=&page=&per_page=30&safesearch=true`
  - `video` → `https://pixabay.com/api/videos/?...`
- Renditions:
  - Videos: `large`, `medium`, `small`, `tiny` where `url` isn't empty.
  - Images: `largeImageURL`, `webformatURL`.
- Licence `named('pixabay')`; creator `user`.
- `previewHosts`: `cdn.pixabay.com`, `pixabay.com`.

**Openverse** (no key required; optional `keyFields ['clientId', 'clientSecret']` exchanged for a bearer token at `https://api.openverse.org/v1/auth_tokens/token/`):
- Endpoints:
  - `image` → `https://api.openverse.org/v1/images/?q=&page=&page_size=30&license_type=` (+ `extension=gif` for category `gif`)
  - `music` and `sfx` → `https://api.openverse.org/v1/audio/?q=&page=&page_size=30&category=music|sound_effect`
- `thumbnail` = the result's `thumbnail` (served by `api.openverse.org`).
- Waveform `{kind: 'lazy'}`, which the renderer resolves through `openshelf:waveform` (Task 15) to `https://api.openverse.org/v1/audio/<id>/waveform/`.
- Licence `fromCc(license, license_version)`; `creditLine` = the result's `attribution`.
- One rendition, `{id: 'original', url, ext: filetype}`.
- `previewHosts`: `api.openverse.org` (thumbnails). Audio previews only for URL hosts already in other adapters' lists; otherwise `preview: null`.

**Wikimedia Commons** (no key):
- Endpoint: `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=30&gsroffset=<page*30>&gsrsearch=<q> <filter>&prop=imageinfo&iiprop=url|size|mime|extmetadata|mediatype&iiurlwidth=480`
- `<filter>` per category:

  | Category | Filter |
  |---|---|
  | `video` | `filetype:video` |
  | `image` | `filetype:bitmap -filemime:image/gif` |
  | `gif` | `filemime:image/gif` |
  | `music`, `sfx` | `filetype:audio` |
- Licence from `extmetadata.LicenseUrl` through `fromCc`; `PD` → `pdm`; otherwise `unknown`.
- Creator: `extmetadata.Artist` with tags stripped.
- One rendition, `{id: 'original', url, ext}` from the mime type.
- `previewHosts`: `upload.wikimedia.org`.

- [ ] **Step 1: Write the failing tests**, one fixture per endpoint:
  - Each adapter maps its fixture's first item to the exact `Result` (spell out `title`, `creator`, `licence.code`, the rendition ids and labels, and `thumbnail`).
  - `hasMore` is false on the last page.
  - Pexels sends `Authorization: <key>`.
  - Pixabay rejects with `KEY_REJECTED` on a 400 `[ERROR 400] Invalid or missing API key`.
  - Openverse's `gif` category adds `extension=gif`.
  - The Wikimedia GIF filter is in the URL.
- [ ] **Step 2:** Run `node --test tests/sources-a.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement the four adapters.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(open-shelf): Pexels, Pixabay, Openverse and Wikimedia sources`.

---

### Task 9: Adapters: Freesound (with login), NASA, Internet Archive, ccMixter, Jamendo

**Files:**
- Create `plugin/apps/open-shelf/sources/{freesound,nasa,archive,ccmixter,jamendo}.js` and `plugin/apps/open-shelf/freesound-auth.js`.
- Tests: `tests/sources-b.test.js`, `tests/freesound-auth.test.js`, with fixtures.

**Interfaces.**

**Freesound** (`keyFields ['clientId', 'clientSecret']`; the client secret doubles as the API token, `keyUrl https://freesound.org/apiv2/apply/`):
- Endpoint: `https://freesound.org/apiv2/search/text/?query=&page=&page_size=30&fields=id,name,username,license,duration,previews,images,url&token=<secret>&filter=<f>`
- Filter per category:
  - `sfx` → `duration:[0 TO 30]`
  - `music` → `tag:music OR tag:loop`
- Licence via `fromCc(license)`.
- Waveform `{kind: 'image', url: images.waveform_m}`.
- Renditions:
  - Always `{id: 'preview-hq', label: 'Preview quality (MP3)', url: previews['preview-hq-mp3'], ext: 'mp3'}`.
  - Plus `{id: 'original', label: 'Original file', url: 'https://freesound.org/apiv2/sounds/<id>/download/', auth: 'freesound'}`.
- `previewHosts`: `cdn.freesound.org`.

`createFreesoundAuth({secrets, http, openWindow})` returns `{login(), logout(), accessToken() -> Promise<string|null>, loggedIn()}`:
- `login` opens `https://freesound.org/apiv2/oauth2/authorize/?client_id=<id>&response_type=code` in a sandboxed window with no preload. It watches navigations for `?code=`, exchanges the code at `https://freesound.org/apiv2/oauth2/access_token/` (`grant_type=authorization_code`), and stores `accessToken`, `refreshToken` and `expiresAt` through `secrets`.
- `accessToken()` refreshes when `expiresAt` is less than 60 s away.

**NASA** (no key):
- Endpoint: `https://images-api.nasa.gov/search?q=&page=&media_type=video|image|audio`, with `video` / `image` / `sfx` mapping to those media types.
- Renditions come from fetching the item's `href` (the asset manifest), one per file: `~orig`, `~large`, `~medium` for video and images; `.mp3`/`.wav` for audio.
- Licence `named('nasa')`; creator `data[0].center`.
- `previewHosts`: `images-assets.nasa.gov`.

**Internet Archive** (no key):
- Endpoint: `https://archive.org/advancedsearch.php?q=<q> AND <scope>&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=licenseurl&rows=30&page=&output=json`, with scope:
  - `video` → `collection:(prelinger) AND mediatype:(movies)`
  - `music` → `collection:(musopen) AND mediatype:(audio)`
- Renditions come from `https://archive.org/metadata/<id>`: files whose `format` is `h.264`, `MPEG4`, `512Kb MPEG4`, `VBR MP3`, `Flac` or `Ogg Vorbis`.
- Licence `fromCc(licenseurl)`, else `unknown`.
- Thumbnail `https://archive.org/services/img/<id>`.
- `previewHosts`: `archive.org`.

**ccMixter** (no key):
- Endpoint: `https://ccmixter.org/api/query?f=json&search=<q>&limit=30&offset=<page*30>&sort=rank`
- Licence `fromCc(license_url)`.
- Renditions: one per `files[]`, from `download_url`.
- Preview: the first mp3.
- `previewHosts`: `ccmixter.org`.

**Jamendo** (`keyFields ['clientId']`, `keyUrl https://devportal.jamendo.com/`):
- Endpoint: `https://api.jamendo.com/v3.0/tracks/?client_id=&format=json&limit=30&offset=&search=<q>&include=licenses&audioformat=mp32`
- Licence `fromCc(license_ccurl)`.
- Waveform `{kind: 'peaks', peaks: JSON.parse(waveform).peaks}`.
- Renditions: `audiodownload` when `audiodownload_allowed`.
- Preview `audio`.
- `previewHosts`: `prod-1.storage.jamendo.com`, `usercontent.jamendo.com`.

- [ ] **Step 1: Write the failing tests**, fixture mapping for each adapter as in Task 8, plus:
  - A Freesound result without a login still offers `preview-hq`.
  - `accessToken()` refreshes when it expires in 30 s (the fake `postForm` is called with `grant_type=refresh_token`).
  - `login` resolves after the fake window navigates to `...?code=abc`.
  - A Jamendo result with `audiodownload_allowed: false` has no renditions and is dropped.
  - A NASA asset manifest maps to 3 video renditions, highest first.
- [ ] **Step 2:** Run `node --test tests/sources-b.test.js tests/freesound-auth.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(open-shelf): Freesound, NASA, Internet Archive, ccMixter and Jamendo sources`.

---

### Task 10: Adapters: GIPHY and LottieFiles

**Files:** Create `plugin/apps/open-shelf/sources/{giphy,lottiefiles}.js`. Test: `tests/sources-c.test.js`.

**Interfaces.**

**GIPHY** (`keyFields ['apiKey']`, `keyUrl https://developers.giphy.com/dashboard/`, attribution `'Powered by GIPHY'`):
- Endpoints:
  - `gif` → `https://api.giphy.com/v1/gifs/search?api_key=&q=&limit=30&offset=&rating=pg-13`
  - `sticker` → `https://api.giphy.com/v1/stickers/search?...`
- Renditions:
  - Original GIF: `{id: 'gif', url: images.original.url, ext: 'gif'}`
  - `{id: 'webp', url: images.original.webp, ext: 'webp'}`
  - For gifs only, `{id: 'mp4', url: images.original.mp4, ext: 'mp4'}`
- Thumbnail `images.fixed_width_still.url`; preview `{kind: 'image', url: images.fixed_width.url}`.
- Licence `named('giphy')`.
- `previewHosts`: `media.giphy.com`, `media0.giphy.com` to `media4.giphy.com`, `i.giphy.com`.

**LottieFiles.** First, a 30-minute spike: check whether LottieFiles offers a public, keyless search endpoint whose terms allow this use. Its "Free API" page is `https://lottiefiles.com/free-animations/api`; also check `https://graphql.lottiefiles.com`. Record the finding at the top of `lottiefiles.js`.
- **If one exists:** an adapter for category `sticker`, with renditions `{id: 'lottie', ext: 'json'}` (and `.lottie` if offered), licence `named('lottie-simple')`, and a thumbnail from the result's image or gif preview.
- **If not:** export `{id: 'lottiefiles', browseOnly: true, name: 'LottieFiles', categories: ['sticker'], previewHosts: []}`. The aggregator skips `browseOnly` sources, and Task 12 lists it in **Browse sites**.

- [ ] **Step 1: Write the failing tests:**
  - GIPHY fixture mapping. Stickers have no `mp4` rendition.
  - The `rating=pg-13` parameter is present.
  - Licence badge `nc`.
  - LottieFiles: either fixture mapping, or `browseOnly` is skipped by the aggregator.
- [ ] **Step 2:** Run `node --test tests/sources-c.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(open-shelf): GIPHY and LottieFiles sources`.

---

### Task 11: Download service, conversions, analysis for every kind

**Files:**
- Create `plugin/apps/open-shelf/service.js` and `plugin/apps/open-shelf/convert.js`.
- Modify:
  - `plugin/core/tools.js`: `fetchToFile` gains `onProgress({received, total})` and `maxBytes`.
  - `plugin/apps/clip-grabber/analysis.js`: `cacheDirFor` uses `entryKey`, and a `waveform` step is added for audio.
  - `plugin/apps/clip-grabber/library-ipc.js`: `safeCacheDir` uses `entryKey`.
  - `plugin/core/media-protocol.js`: MIME types for `.mov`, `.wav`, `.mp3`, `.flac`, `.png`, `.gif`, `.webp`.
- Tests: `tests/os-service.test.js`, `tests/convert.test.js`, `tests/analysis.test.js`, `tests/media-protocol.test.js`.

**Interfaces.** Consumes Tasks 2, 3, 6, 7 and the facts file's **Lottie import** heading. Produces:
- `planConversion({category, ext, hasAlpha}) -> {action: 'keep'|'prores4444'|'h264'|'wav'|'lottie-render', outExt}`:

  | Input | Action |
  |---|---|
  | `gif` or `webp`, category `sticker` or `hasAlpha` | `prores4444` → `.mov` |
  | `gif` or `webp`, otherwise | `h264` → `.mp4` |
  | `webm` or `ogv` video | `h264` |
  | `ogg`, `opus`, `oga` or audio `webm` | `wav` |
  | `json` or `lottie`, when the facts say NOT SUPPORTED | `lottie-render` |
  | anything else | `keep` |
- `buildConvertArgs(action, input, output, {fps}) -> string[]`:
  - `prores4444`: `-c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -an`
  - `h264`: the existing encoder choice (NVENC or libx264), `-pix_fmt yuv420p`, `-movflags +faststart`
  - `wav`: `-c:a pcm_s16le`
- `detectAlpha(ffmpeg, file, run) -> Promise<boolean>`. It runs `ffmpeg -i <file> -vf alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YMIN -f null -` and returns true when any `lavfi.signalstats.YMIN=` value is below 255. A file with no alpha plane (alphaextract fails) gives false.
- `renderLottie` (only when needed). A hidden offscreen `BrowserWindow` (`offscreen: true`, `transparent: true`, no preload) loads a local `plugin/apps/open-shelf/lottie-render.html` with a vendored `lottie_light.min.js`. It writes PNG frames and encodes them to ProRes 4444. **Vendoring is allowed only for this fallback**, pinned to a version at least 2 weeks old, with a licence header kept.
- `createShelfService({settings, library, analyzer, http, aggregator, secrets, freesoundAuth, tools, run, fs, encoder})` returns `{runJob(job, {signal, onProgress})}`, where a job is `{resultId | capture, renditionId, category, location, destDir, projectName, meta}`.
  - Downloads to `<destDir>\.editingsuite-tmp\<jobId>\source.<ext>`, with `maxBytes` 2 GiB.
  - Converts if needed.
  - Probes width, height, fps, frames and duration through `analysis.videoInfo`, or an audio duration parse.
  - Moves to `<destDir>\<buildShelfFilename>` through `copyNoOverwrite`. An existing final file counts as downloaded.
  - Deletes the job's `.editingsuite-tmp\<jobId>` folder afterwards, on success, failure or cancel, so the original of a converted file is never kept.
  - Adds a library entry with every Task 3 field and `tags: categoryTags[category]`.
  - Enqueues analysis.
  - `findBySource` hit in the same folder → reuse. In another folder with `location` `project` → copy.
- The analyzer, for `music` / `sfx` entries, writes `waveform.png` with `-filter_complex aformat=channel_layouts=mono,showwavespic=s=1600x120:colors=#f0a24a -frames:v 1` into the cache dir. It skips the filmstrip and scenes for audio and images.

- [ ] **Step 1: Write the failing tests:**
  - `planConversion` covers each row of the table above.
  - `buildConvertArgs('prores4444', ...)` contains `prores_ks`, `4444` and `yuva444p10le`.
  - **detectAlpha reads signalstats YMIN across frames:** stderr with YMIN 255, 255, 0 → true; all 255 → false.
  - Service with fake http/fs/run:
    - A Pexels rendition lands at `'<dest>\\Ocean [pexels-9].mp4'` with `kind: 'video'` and `tags: ['Stock Video']`.
    - A GIPHY sticker gets converted to `.mov` and `hasAlpha: true`.
    - A file over 2 GiB fails with `FILE_TOO_LARGE`.
    - A Freesound `original` rendition sends `Authorization: Bearer <token>`. Without a login it fails with `LOGIN_REQUIRED`.
  - `cacheDirFor` of an Open Shelf entry is `.editingsuite-cache\freesound-1-original`.
  - The media MIME type for `.mov` is `video/quicktime`.
- [ ] **Step 2:** Run the test files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(open-shelf): download service, conversions and audio waveforms`.

---

### Task 12: Browser panel and paste-a-link

**Files:** Create `plugin/apps/open-shelf/browse.js` and `plugin/apps/open-shelf/capture.js`. Tests: `tests/browse.test.js`, `tests/capture.test.js`.

**Interfaces.** Produces:
- `BROWSE_SITES`, a frozen object:

  | Site | Start URL | Hosts | Licence |
  |---|---|---|---|
  | `pixabay-music` | `https://pixabay.com/music/` | `pixabay.com`, `cdn.pixabay.com` | `pixabay` |
  | `pixabay-sfx` | `https://pixabay.com/sound-effects/` | (same) | `pixabay` |
  | `pixabay-gifs` | `https://pixabay.com/gifs/` | (same) | `pixabay` |
  | `tenor` | `https://tenor.com/` | `tenor.com`, `media.tenor.com`, `c.tenor.com` | `tenor` |
  | `lottiefiles` | `https://lottiefiles.com/free-animations/` | `lottiefiles.com`, `assets*.lottiefiles.com`, `lottie.host` | `lottie-simple` |

  The default categories are music, sfx, gif, gif and sticker respectively.
- `allowedHost(siteId, url) -> boolean`: `https:` only, an exact host or a `*.` suffix match.
- `acceptDownload({siteId, url, filename, totalBytes}) -> {ok: true, ext} | {ok: false, reason}`:
  - The extension must be one of `mp3`, `wav`, `ogg`, `flac`, `m4a`, `mp4`, `mov`, `webm`, `gif`, `webp`, `png`, `jpg`, `jpeg`, `json`, `lottie`.
  - The host must be allowed.
  - The size must be at most 2 GiB.
  - Reasons: `NOT_MEDIA`, `HOST_NOT_ALLOWED`, `FILE_TOO_LARGE`.
- `openBrowse(siteId, {onCaptured})` opens the panel window:
  - `partition: 'persist:openshelf-' + siteId`, `sandbox`, `contextIsolation`, no preload.
  - `will-navigate`/`will-redirect` to an off-list host → `preventDefault` + toast "Opened outside Open Shelf" + `shell.openExternal` (`http(s)` only).
  - `setWindowOpenHandler` loads allowed URLs in the same window and denies the rest.
  - `session.on('will-download')` → `acceptDownload`. Accepted files go to `%TEMP%\EditingSuite\captures\<captureId>.<ext>`, then `onCaptured`.
  - A context menu on image, video and audio media adds **Add to Open Shelf**, which downloads `params.srcURL` through the same session.
  - Page metadata comes from `executeJavaScriptInIsolatedWorld`: `document.title`, `og:title`, `meta[name=author]`, each cut to 200 characters and treated as untrusted text.
- `capture.js`:
  - `createCaptures()` returns `{add(file, suggested) -> captureId, take(captureId) -> {file, suggested} | null}`, holding up to 20 captures. Untaken captures are deleted after 1 h.
  - `suggested` is `{category, title, creator, licenceCode, pageUrl, siteId}`.
- `pasteLink({url, ...}) -> captureId`. The download uses `http`, with the same extension and size rules and no host rule. Only `https:` and `http:` are allowed, and localhost and private-network addresses are refused.

- [ ] **Step 1: Write the failing tests:**
  - **rejects non-media and off-list downloads:** `setup.exe` → `NOT_MEDIA`; `https://evil.example/a.mp3` for `tenor` → `HOST_NOT_ALLOWED`; 3 GiB → `FILE_TOO_LARGE`; `https://media.tenor.com/x.gif` → ok with `gif`.
  - `allowedHost('lottiefiles', 'https://assets9.lottiefiles.com/a.json')` → true; `http://pixabay.com` → false.
  - `pasteLink` refuses `http://127.0.0.1/a.mp4` and `file:///C:/a.mp4`.
  - A capture is gone after `take`, and expires after 1 h with a fake clock.
- [ ] **Step 2:** Run the two test files. Expected: FAIL.
- [ ] **Step 3:** Implement. The window code itself isn't unit-tested beyond the pure helpers; it's checked by hand in Task 20.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(open-shelf): browser panel and paste-a-link capture`.

---

### Task 13: Timeline maths: loops, stills, top track

**Files:** Modify `plugin/core/timeline-math.js`. Test: `tests/timeline-math.test.js`.

**Interfaces.** Consumes the facts file's **Still append**, **Audio-only append** and **Back-to-back appends** headings. Produces (exported on the same UMD object):
- `loopPieces({startSec, durationTlFrames, tlFps, clipFps, clipFrames, loop}) -> {pieces: [{startFrame, endFrame, recordOffset, placedTlFrames}], placedTlFrames, shortByFrames}`.
  - The first piece starts at `round(startSec × clipFps)` and runs until the clip ends or the slot is full, using `maxSrcFrames` of the remaining frames.
  - With `loop`, each further piece starts at frame 0 and gets the same treatment. Pieces are placed back to back (`recordOffset` = the sum of the previous `placedTlFrames`).
  - Stops when the remainder is 0 or `maxSrcFrames(remainder) === 0` (rates that can't fit 1 frame). That last case is reported as under-fill, as R8 does.
  - Without `loop` it's one piece, and the result equals `sourceRange`'s, including `shortByFrames`.
  - A cap of 500 pieces guards against tiny clips. Over the cap it throws `TOO_MANY_PIECES`.
- `stillPieces({durationTlFrames, unitsPerTlFrame})` returns one piece `{startFrame: 0, endFrame: durationTlFrames × unitsPerTlFrame, recordOffset: 0, placedTlFrames: durationTlFrames}`. `unitsPerTlFrame` comes from the facts file (expected 1).
- `secondsToTlFrames(sec, tlFps)`: `Math.round(sec × tlFps)`, minimum 1.
- `pickTopTrack(tracks, recStart, recEnd) -> {trackIndex, needsNewTrack}`. `top` is the highest 1-based index of a track (V1 included) with an item overlapping the range. Returns the lowest free track ≥ `max(top + 1, 2)`, or a new one.

- [ ] **Step 1: Write the failing tests:**
  - **loopPieces fills slot exactly across rates:** `{startSec: 0, durationTlFrames: 150, tlFps: 24000/1001, clipFps: 30, clipFrames: 60, loop: true}` → the `placedTlFrames` sum is 150 (or the R8 under-fill with `shortByFrames` 0 when the rates make 150 impossible). Assert both totals by computing with `placedLength`.
  - **loopPieces pieces are contiguous:** every `recordOffset[i] === recordOffset[i-1] + placedTlFrames[i-1]`, and every piece after the first starts at 0.
  - `loop: false` with a 60-frame clip in a 150-frame 30 fps slot → 1 piece, `shortByFrames` 90.
  - A 1-frame clip in a 100,000-frame slot throws `TOO_MANY_PIECES`.
  - `stillPieces({durationTlFrames: 150, unitsPerTlFrame: 1}).pieces[0].endFrame === 150`.
  - `pickTopTrack` with busy V1 and V3 in range → track 4. With only V1 busy → 2. With nothing busy → 2.
- [ ] **Step 2:** Run `node --test tests/timeline-math.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(core): loop pieces, still pieces and top-track picking`.

---

### Task 14: Bridge `placeMedia`, the Open Shelf placer and credits

**Files:**
- Modify `plugin/core/resolve-bridge.js`.
- Create `plugin/core/place-guard.js` (moving `snapshot` and `changedSince` out of the Clip Grabber placer, which then imports them), `plugin/apps/open-shelf/placer.js` and `plugin/apps/open-shelf/credits.js`.
- Tests: `tests/resolve-bridge.test.js`, `tests/os-placer.test.js`, `tests/credits.test.js`, `tests/placer.test.js` (still green).

**Interfaces.** Consumes Tasks 4, 6 and 13 and the facts headings **SetFades** and **Crop scaling**. Produces:
- `bridge.placeMedia(item, target, opts) -> {placed, reason?, trackIndex, pieces, placedTlFrames, shortByFrames, warnings}`.
  - `target` is `{kind: 'slot', timelineId, timelineName, marks, startSec}` or `{kind: 'playhead', timelineId, timelineName, recordFrame, startSec, endSec?, durationSec?}`.
  - `opts` is `{media: 'video'|'still'|'audio', loop, trackRule: 'lowest'|'top', scaling: 'fill'|'fit'|'off'|'crop', clipColor, marker, fadeInSec, fadeOutSec}`.
  - The ranges:
    - `still`: `stillPieces` of the slot length, or `secondsToTlFrames(durationSec)`.
    - `video` and `audio`: `loopPieces` (slot), or a single `freeRange` piece (playhead).
  - The track is picked once for the whole placed range (`pickTrack` or `pickTopTrack` over that media's tracks). New tracks are added as Clip Grabber does.
  - All pieces are appended in one `AppendToTimeline` call (or one per piece, whichever the facts file shows is gap-free), with `mediaType` 1 for `video`/`still` and 2 for `audio`.
  - Options:
    - Scaling (`crop` uses the measured constant) and clip colour go on every piece.
    - The marker goes on the first piece only.
    - `SetFades`: `FadeIn` on the first piece, `FadeOut` on the last, `secondsToTlFrames`, each clamped to that piece's length.
    - A failing option is a warning, as in `applyPlacementOptions`.
  - Keeps the reasons `TIMELINE_CHANGED`, `NO_TIMELINE`, `OFFSET_PAST_END`, `EMPTY_RANGE`, `APPEND_FAILED`, and adds `TOO_MANY_PIECES`.
- `createShelfPlacer({bridge, library, settings, fs, destinationFor, getContext, credits, keywordSync})` returns `{place({entryId, mode, startSec, endSec?, durationSec?, loop?, fadeInSec?, fadeOutSec?, expect})}`.
  - `media`: `still` for `image`, `audio` for `music`/`sfx`, otherwise `video`.
  - `trackRule`: `top` for `gif`/`sticker`, otherwise `lowest`.
  - `scaling`: `crop` when `hasAlpha` or `sticker`, otherwise `settings.scaling`.
  - Clip colour: `categoryColors[kind]`, when `clipColor.enabled`.
  - Marker: `markerFor`, with the note from `noteFor`.
  - Copies into the project folder unless `location === 'global'`, as Clip Grabber does.
  - Imports with `binPath(kind)`, comment `noteFor(entry)`, and Keywords as in Task 5.
  - Calls `credits.add(projectBase, entry)` when `entry.licence.creditRequired` is true, whatever the badge.
  - Warnings:
    - "Sound ends Xs before Out" when audio isn't looped and `shortByFrames > 0`.
    - "Repeated N× to fill the slot" when `pieces > 1`.
  - `mode: 'pool'` imports and sets Media Pool marks as Clip Grabber does (images: no marks).
- `createCredits({fs})` returns `{add(baseDir, entry) -> {added: boolean}, list(baseDir) -> string[]}`.
  - The file is `<baseDir>\credits.txt`, UTF-8, one `creditLine` per line, de-duplicated by the line's exact text.
  - Writes are atomic (tmp + rename).

- [ ] **Step 1: Write the failing tests**, using the bridge promise fakes:
  - A slot of 150 frames at 30 fps with a 60-frame clip, video, `loop` → 3 pieces appended at record frames r, r+60 and r+120, with `startFrame` 0 on pieces 2 and 3, and the last one 30 frames long.
  - A still on a 120-frame slot → one append with `endFrame` 120 (× the measured units).
  - Audio with `fadeInSec` 0.5 and `fadeOutSec` 1 at 30 fps → `SetFades({FadeIn: 15, FadeOut: 0})` on the first piece and `SetFades({FadeIn: 0, FadeOut: 30})` on the last. A single piece gets both.
  - A sticker over V2 in range → placed on V3 with crop scaling.
  - Placer:
    - A `cc-by` SFX → marker `Yellow`, forced, even with `creditMarker.enabled: false`; `credits.add` called; `importFile` `binPath ['Editing Suite', 'Open Shelf', 'SFX']`; Keywords `add ['SFX']`.
    - A GIPHY GIF → marker `Red`, no credits line. A `cc-by-nc` track → marker `Red` and a credits line.
    - A global entry isn't copied.
    - Unlooped audio shorter than the slot → the warning "Sound ends 1.0s before Out".
  - `credits.add` twice with the same entry → one line.
  - `tests/placer.test.js` still passes, with Clip Grabber now importing guard functions from `place-guard.js`.
- [ ] **Step 2:** Run the test files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(open-shelf): media placement with loops, stills, fades, licence markers and credits`.

---

### Task 15: Open Shelf IPC, preload, main wiring and CSP

**Files:**
- Create `plugin/apps/open-shelf/ipc.js`.
- Modify `plugin/preload.js`, `plugin/main.js` (wiring, a second queue in the close guard, secrets, browse windows, `analyzer.dispose` unchanged) and `plugin/ui/index.html` (CSP and script tags for Task 17–19 files, added by those tasks).
- Tests: `tests/os-ipc.test.js`, `tests/csp.test.js` (new).

**Interfaces.** Produces these channels, all guarded, with every argument validated as in `cleanPlaceRequest`:
- `openshelf:sources` → `[{id, name, categories, keyFields, hasKey: {field: bool}, enabled, keyUrl, browseOnly, attribution, loggedIn?}]`.
- `openshelf:search` `{query (1–200 chars), category, sourceIds?, filters, cursor?}` → aggregator result. Items are stripped to what the cards need, and every URL in them is on a `previewHosts` list or dropped.
- `openshelf:detail` `resultId` → `{result, renditions}`.
- `openshelf:waveform` `resultId` → `{peaks}`, for Openverse `lazy` waveforms, with at most 2 fetches in flight.
- `openshelf:download` `{resultId, renditionId, location?}` → queue job. The destination is read at the click, as `grabber:download` does.
- `openshelf:cancel`, `openshelf:list`, and the event `openshelf:jobs`.
- `openshelf:browse` `siteId`, the event `openshelf:captured {captureId, suggested}`, and `openshelf:ingest` `{captureId, category, title, creator, licenceCode, creditLine?, location?}` → queue job.
- `openshelf:pasteLink` `{url, category, title, creator?, licenceCode, creditLine?, location?}` → queue job.
- `openshelf:place` (the Task 14 request).
- `openshelf:credits` → `{baseDir, lines}` for the current project.
- `secrets:set` `{sourceId, field, value (1–500 chars)}` → `{hasKey: true}`. `secrets:clear` `sourceId`. `secrets:test` `sourceId` → `{ok, message}`, which runs a 1-result search for `"test"`.
- `freesound:login` and `freesound:logout`.
- Preload exposes `suite.shelf.*`, `suite.secrets.*` and `suite.freesound.*` with the same names.
- `csp.test.js` reads `index.html` and asserts that its `img-src` and `media-src` equal the base policy plus the sorted union of `previewHosts` (as `https://<host>`).

- [ ] **Step 1: Write the failing tests:**
  - `openshelf:search` with a 300-character query throws "That search is too long.".
  - A result item whose `thumbnail` host isn't in `previewHosts` reaches the renderer with `thumbnail: null`.
  - `openshelf:download` with an unknown `resultId` throws "That result has expired — search again.".
  - `secrets:set` never echoes the value, and `openshelf:sources` shows `hasKey.apiKey === true` afterwards.
  - A sender other than `index.html` is rejected.
  - CSP equals the union.
- [ ] **Step 2:** Run the two test files. Expected: FAIL.
- [ ] **Step 3:** Implement, including the `index.html` CSP.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(open-shelf): IPC, preload, main wiring and preview CSP`.

---

### Task 16: Mockup checkpoint (user gate)

**Files:** Add artboards to the existing Design canvas artifact `https://claude.ai/artifact/7qVrtwsjnTbYHNhdAPbYVw` (sources in the session scratchpad `cg-canvas/project/`). The controller does this task.

- [ ] **Step 1: Add artboards in the approved suite style:**
  - `OpenShelf-Search.dc.html`: category tabs, source chips with statuses, licence and duration filters, the card grid with badges and waveforms, the slot readout, **Browse sites ▾**.
  - `OpenShelf-Detail.dc.html`: preview, licence block with credit line, renditions, Download with the Project/Global toggle.
  - `OpenShelf-Audio.dc.html`: the waveform player with the window, In/Out, fade-in/out fields, the Loop toggle and the three place buttons.
  - `OpenShelf-Capture.dc.html`: the "Add to Open Shelf" dialog (category, title, creator, licence, credit line).
  - `OpenShelf-Credits.dc.html`: the credits list with **Copy all**.
  - `Settings-Sources.dc.html` and `Settings-Tags.dc.html`.
  - `LegacyBin.dc.html`: the move prompt.

  Interactive where cheap: tabs, the Loop toggle, fade fields.
- [ ] **Step 2:** Wait for the user to approve or ask for changes. Iterate until approved. **Do not start Task 17 before approval.**
- [ ] **Step 3:** Record any new tokens in `plugin/ui/tokens.css`. Commit with the message `design: Open Shelf screens approved`.

---

### Task 17: Open Shelf search and detail UI

**Files:**
- Create in `plugin/ui/apps/open-shelf/`:
  - `view.js` (`registerApp({id: 'open-shelf', name: 'Open Shelf', icon: 'shelf'})`, plus the `shelf` icon in `shell.js`)
  - `search-view.js`, `result-card.js`, `detail-view.js`
  - `shelf-logic.js` (pure, UMD-lite)
  - `view.css`
- Modify `plugin/ui/index.html` (scripts) and `plugin/ui/dev/mock-suite.js` (a fake `suite.shelf`).
- Test: `tests/shelf-logic.test.js`.

**Interfaces.** Consumes the Task 15 IPC and the approved mockups. Produces `shelf-logic.js`:
- `mergePage(state, response) -> state`: appends items, de-duplicates by `resultId`, updates statuses, sets `done` when every source is exhausted or errored.
- `chipFor(source, status) -> {label, tone: 'ok'|'warn'|'error'|'off', title}`.
- `badgeFor(licence) -> {badge, label}`, re-exported from `licence.js`.
- `shouldLoadMore(scrollBottomPx, viewportPx, loading, done) -> boolean`: within 600 px of the bottom.
- `renditionLabel(r)`: `'3840×2160 · 25 fps · ~120 MB'`, with parts dropped when unknown.

View behaviour:
- Tabs, chips, filters and an infinite scroll driven by `shouldLoadMore`.
- Card hover plays a muted video or image preview. The audio play button plays one preview at a time.
- Waveform: an `image` URL is shown as an image; `peaks` and `lazy` are drawn as bars, with `lazy` fetched when the card enters the viewport.
- GIPHY results show "Powered by GIPHY" under the grid.
- Each card's source name links to the result's `sourceUrl`, opened in the external browser. This is the link back Pexels asks for, and it applies to every source.
- The detail view opens over the grid, keeping the scroll position.
- Download shows the Project/Global toggle (default `saveTo`). The finished download opens the player (Task 18).

- [ ] **Step 1: Write the failing tests** for each `shelf-logic` function:
  - `mergePage` drops a duplicate `resultId` and sets `done` only when every source is exhausted or errored.
  - `chipFor` with `{error: 'RATE_LIMITED'}` → tone `warn`, label "Rate limited — try again in a minute".
  - `shouldLoadMore(500, 400, false, false)` → true; when `loading` → false.
  - `renditionLabel` without a size → `'1920×1080 · 30 fps'`.
- [ ] **Step 2:** Run `node --test tests/shelf-logic.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement the logic, then the views. Check them in the dev page (`plugin/ui/dev/`) with the mock suite.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(ui): Open Shelf search, cards and detail`.

---

### Task 18: Players, placement, capture dialog and credits UI

**Files:**
- Create `plugin/ui/apps/open-shelf/{audio-player.js, audio-player-logic.js, place-panel.js, capture-dialog.js, credits-panel.js}`.
- Modify `plugin/ui/apps/clip-grabber/player-view.js` and `player-logic.js` to accept `opts = {place(req), kind, showAudioToggle, loopNote}`, so Open Shelf reuses them for video, GIF, sticker and image.
- Test: `tests/audio-player-logic.test.js`, plus additions to `tests/player-logic.test.js`.

**Interfaces.** Consumes the Task 15 IPC and Task 14's request shape. Produces:
- `audio-player-logic.js`:
  - `clampFades({fadeInSec, fadeOutSec, lengthSec}) -> {fadeInSec, fadeOutSec}`: each 0–30 and together at most `lengthSec`.
  - `slotNote({clipSec, startSec, slotSec, loop}) -> string|null`:
    - "Repeats 3× to fill" when looping and the clip is shorter;
    - "Ends 1.2s before Out" when not looping;
    - null when it fits.
  - `defaultFades(kind, settings)` reads `audioFades[kind]`.
- `player-logic.js` additions:
  - `stillDurationSec(settings, marks, tlFps)`: the slot length in seconds when slot mode, otherwise `imageDurationSec`.
  - `videoLoopNote({clipSec, startSec, slotSec})`: the same wording as `slotNote` with `loop: true`.

UI:
- Audio player: the waveform image (from `waveform.png` through `es-media`), the drag window (snapping off), I/O keys, the fade fields, the Loop toggle (off by default) and Place in slot / Place at playhead / Add to Media Pool.
- Image player: the still plus a duration field.
- **Capture dialog:** opens on `openshelf:captured` with the suggested values, then sends `openshelf:ingest`.
- **Paste link:** a field in the Open Shelf header opening the same dialog.
- **Credits panel:** lists `openshelf:credits` with **Copy all** (clipboard-sanitized-write).
- Place results show warnings as toasts, like Clip Grabber.

- [ ] **Step 1: Write the failing tests:**
  - `clampFades({fadeInSec: 2, fadeOutSec: 2, lengthSec: 3})` → total 3, in proportion (1.5 / 1.5).
  - `slotNote({clipSec: 2, startSec: 0, slotSec: 5, loop: true})` → "Repeats 3× to fill".
  - `slotNote({clipSec: 2, startSec: 0, slotSec: 3.2, loop: false})` → "Ends 1.2s before Out".
  - `stillDurationSec` with marks of 120 frames at 24 fps → 5.
  - The existing player-logic tests still pass.
- [ ] **Step 2:** Run the two test files. Expected: FAIL.
- [ ] **Step 3:** Implement. Check in the dev page.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(ui): Open Shelf players, placement, capture and credits`.

---

### Task 19: Settings, Library and Clip Grabber UI updates

**Files:**
- Modify `plugin/ui/apps/clip-grabber/settings-view.js` (or split it into `plugin/ui/settings/` if it grows past ~400 lines), `plugin/ui/apps/library/library-view.js`, `library-drawer.js`, `plugin/ui/apps/clip-grabber/link-view.js` (the Project/Global toggle) and `view.js` (the old-bin prompt).
- Test: `tests/ui-format.test.js` (any new pure helpers).

**Interfaces.** Consumes Tasks 2, 3, 5 and 15. The UI:
- **Settings sections:**
  - **Tags:** list, add, rename (through `renameTag`), remove, and per-category default tags.
  - **Folders:** the Save-to default and the global folder picker.
  - **Images:** duration.
  - **Audio:** default fades for music and SFX.
  - **Clip colours:** per category.
  - **Licences:** Hide non-commercial.
  - **Sources:** per source, an on/off switch, key fields (password-type inputs, never pre-filled; "Key saved" when `hasKey`), **Get a free key** (opens `keyUrl` externally), **Test**, and Freesound **Log in / Log out**.

  The old "Media Pool bin" field is removed.
- **Library:**
  - Type and Licence filters, and a badge on each card.
  - Open Shelf items open in Open Shelf's player.
  - The drawer shows the licence block and credit line.
- **Clip Grabber:**
  - The Project/Global toggle next to Download.
  - When `bins:legacyState` says `exists && clipCount > 0 && !asked`, a one-time confirm: "Move the N clips in “YouTube B-Roll” into Editing Suite › Clip Grabber?", with **Move clips** and **Not now**. **Not now** calls `declineLegacy`.

- [ ] **Step 1: Write the failing tests** for any new pure helpers (for example, the Type filter options list equals the 7 categories in Global Constraints order).
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Check in the dev page.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit with the message `feat(ui): suite settings, Library types and licences, Clip Grabber folder toggle and bin move`.

---

### Task 20: In-Resolve check, live source smoke test and README

**Files:**
- Create `scripts/smoke-sources.js`, which runs one real search per **keyless** source (Openverse, Wikimedia, NASA, Internet Archive, ccMixter) and prints counts and the first result's licence.
- Modify `README.md`.

The controller does this task.

- [ ] **Step 1:** Run `node scripts/smoke-sources.js "ocean"`. Expected: each keyless source returns ≥ 1 result with a licence code. Fix any mapping that real data breaks, adding a test for it.
- [ ] **Step 2:** In Resolve, in the project "Editing Suite" only, with temporary timelines:
  - Place one item of each category from keyless sources, in slot and at the playhead.
  - Check the bins, Keywords, Comments, markers and colours.
  - Check a looped video, a looped and an unlooped audio item with fades, and a still at 5 s and in a slot.
  - Check a sticker on top with transparency, using a Wikimedia transparent GIF.
  - Check `credits.txt`.
  - Delete everything temporary afterwards.
- [ ] **Step 3: Keyed sources.** Ask the user to:
  - add their own keys in Settings › Sources (Pexels, Pixabay, Freesound, Jamendo, GIPHY);
  - log in to Freesound;
  - try one search each;
  - try one capture each from Pixabay Music and Tenor through **Browse sites**.

  **The controller never types keys or passwords.** Fix what the user reports.
- [ ] **Step 4:** Update the README:
  - Open Shelf features, sources (with key links), licence badges and markers.
  - The duration rules.
  - The bin tree and folder layout.
  - The Project/Global choice.
  - The "Verified" facts from the facts file.
  - Known limitations: Tenor is browser-only after its API shutdown on 2026-06-30; keyed sources aren't smoke-tested automatically.
- [ ] **Step 5:** Run `npm test`. Expected: PASS. Commit with the message `docs: Open Shelf README and live checks`.
