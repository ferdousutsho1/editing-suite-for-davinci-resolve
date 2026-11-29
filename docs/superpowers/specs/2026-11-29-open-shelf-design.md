# Open Shelf, and the suite's shared bins and tags: design

Date: 2026-11-29 · Status: draft, waiting for your approval (builder check done) · Builds on Clip Grabber v2 (`2026-11-17-clip-grabber-v2-design.md`, built and committed)

## Intent

You use Descript's stock media panel, but its free tier lets you import only from the **top 5 results** of any search. Open Shelf is the second app in the Editing Suite. It's a free-media library inside Resolve with **no cap on choice**: one search across many free sites, results that keep loading, and every result importable. It covers music, sound effects, stock video, stock images, GIFs and stickers.

**Licences.** Sources don't have to be CC0. Any licence with extra conditions (credit, non-commercial, and so on) is **noted when the file is imported** into the project, so you never lose track of what you owe or can't do.

**Placement.** Placing works like Clip Grabber: mark a range on the timeline, pick the part you want, and it fits. Each kind of media has its own duration rules (below).

**Suite-wide organisation, shared by every app in the suite:**
- One Media Pool bin tree: `Editing Suite/<app>/<category>`.
- One tag system: `B-roll`, `SFX`, `BGM` and so on.
- One choice of saving to the **project folder** or a **global folder** for reuse.

This prepares for **The Organizer**, a later app that sorts the timeline by tags. It's on hold and not part of this build.

## Goals

### Shared foundation (all suite apps)

1. **Bin tree.** Everything the suite imports goes under a top-level Media Pool bin called `Editing Suite`:
   - `Editing Suite/Clip Grabber`
   - `Editing Suite/Open Shelf/Music`, `…/SFX`, `…/Videos`, `…/Images`, `…/GIFs`, `…/Stickers`

   Bins are created on first use.
2. **Moving the old bin.** In a project that has the old `YouTube B-Roll` bin, Clip Grabber offers once to move its clips into `Editing Suite/Clip Grabber`. It asks first and only acts on a yes. Nothing moves automatically. A project where you decline isn't asked again.
3. **Tags.**
   - Settings holds a list of tags (add, rename, remove). Each category has default tags applied on download:

     | Category | Default tag |
     |---|---|
     | Clip Grabber | `B-roll` |
     | Music | `BGM` |
     | SFX | `SFX` |
     | Videos | `Stock Video` |
     | Images | `Stock Image` |
     | GIFs | `GIF` |
     | Sticker | `Sticker` |

   - Tags are stored in the suite library. On import they're also written to the Media Pool clip's **Keywords** field, so Resolve's search and smart bins see them and The Organizer can read them later.
   - Tags stay editable per item, in the Library and in the player.
   - Existing Clip Grabber library items get `B-roll` added once.
   - **The Settings list holds suggestions and defaults.** An item can still have any tag (free text, up to today's limits of 20 tags of 40 characters).
     - Renaming a tag in Settings rewrites every library item that has it.
     - Removing a tag from Settings only removes the suggestion; items keep it.
   - **Keywords stay in sync, and the suite only touches its own.**
     - The suite adds or removes only the tags it wrote. Keywords you typed yourself in Resolve are never removed.
     - Keywords in the **open** project are updated straight away when tags change.
     - Other projects catch up the next time they're opened with the plugin running: suite clips under the `Editing Suite` bin get their Keywords refreshed from the library.
4. **Project or global folder.** Every download goes to one of two places:
   - **Project:** this project's folder, as Clip Grabber does today.
   - **Global:** a shared folder for reuse across projects. Its root is set in Settings; the default is `Documents\Editing Suite\Shared`.

   A toggle next to the Download button picks one, defaulting to a value in Settings. The setting is shared by both apps; the toggle is per download.
   - **Folders on disk mirror the bins.** The *project base* is what the project folder is today without the bin-name part:
     - `<media location>\<project>` when the project has a media location;
     - otherwise `<downloads root>\<project>`;
     - or the folder you picked with **Change**, used as the base as it is.

     New downloads go to `<base>\Clip Grabber\` and `<base>\Open Shelf\<Category>\`, and `credits.txt` sits in `<base>`. The global folder uses the same layout under its own root.
   - Files already downloaded stay where they are, and the library still finds them. The cross-project copy check compares against the new folders.
   - The bin move in goal 2 looks for the bin name **currently saved in Settings** (default `YouTube B-Roll`). That setting is then retired.
   - Global files are **not copied** into a project when placed, unlike today's cross-project copy. They're used from the shared folder, because reuse is the point of that folder.
5. **One library.** The existing Library app lists everything from every suite app. It gains a **Type** filter (B-roll, Music, SFX, Video, Image, GIF, Sticker) and a **Licence** filter.
   - **Clip Grabber records the YouTube licence too.** yt-dlp reports it: "Standard YouTube" or Creative Commons.
     - New downloads store it.
     - Older entries show **Unknown** until they're downloaded again.
     - The licence is added to Clip Grabber's existing credit marker note and the Comments field.
     - Clip Grabber's marker rules and colours don't change.

### Open Shelf

6. **Search across sources.**
   - One search box, with a **category tab** above the results: Music, SFX, Videos, Images, GIFs, Stickers.
   - Each tab searches every enabled source that has that category. Results from the sources are **interleaved** (one from each in turn), because their rankings can't be compared.
   - Results **keep loading as you scroll**: each source is paged independently until it runs out. There's no cap.
   - Filters:
     - source chips, to turn sites on and off
     - licence: **No credit needed** / **Credit required** / **Non-commercial**
     - duration, for audio and video
     - orientation, for video and images
7. **Result cards** show:
   - a thumbnail, or a waveform for audio
   - the duration
   - the source's name
   - a **licence badge**
   - a hover preview: video previews play muted; audio plays from a play button on the card

   **Audio waveforms on cards.** Cards show a real waveform when the source supplies waveform data (Freesound, Openverse, Jamendo). Other sources show a plain audio placeholder; nothing is downloaded just to draw a card. The player always draws a real waveform from the downloaded file.

   **Non-commercial** and **unclear-licence** items (GIPHY, Tenor, some Jamendo or Freesound items) get a red **Non-commercial only** badge.
   - They're **shown** by default, because you asked to include them.
   - A Settings switch can hide them.
8. **Detail and download.** Clicking a result shows:
   - a larger preview
   - title, creator and the source page link
   - the full licence text summary and the credit line it requires
   - the **real renditions** that source offers (e.g. Pexels `3840×2160 · 25 fps · ~120 MB`, `1920×1080`, `1280×720`), the same idea as Clip Grabber's real-qualities list
   - **Download**, with the Project/Global toggle

   When the download finishes, the player opens (Clip Grabber's rule: only for the download you just started).
9. **Browser panel for sites without an API.** Pixabay's music, SFX and GIFs, and all of Tenor, have no usable API, because Google shut Tenor's API down on 30 June 2026. Open Shelf opens these sites in **its own built-in browser window**. You browse and press the site's own Download button, or right-click any GIF or image and choose **Add to Open Shelf**.
   - Open Shelf catches the file, asks which category it is (pre-filled from the site section), and files it like any other download.
   - It records the page URL, title, creator (when the page shows one) and the site's licence.
10. **Paste a link.** A box for a direct file link from any site not covered yet. The licence is chosen by hand from a list (CC0, CC-BY, CC-BY-SA, CC-BY-NC, Pixabay, Pexels, Other) plus a credit-line field. This is how you add one-off sources. New searchable sources are added as code on request (see Constraints).
11. **Transparency.**
    - Stickers and transparent GIFs are converted on download to **ProRes 4444 `.mov` with alpha**, so they composite over footage in Resolve.
    - GIFs without transparency are converted to H.264 `.mp4`.
    - Lottie animations: see goal 12.
    - The original downloaded file is not kept. The source page is recorded, so it can be fetched again.
12. **Lottie stickers (LottieFiles).** Resolve 21 supports Lottie natively. If importing a `.json` or `.lottie` file through the API works (to be verified first), Lottie files are imported as they are. If not, Open Shelf renders the animation to ProRes 4444 with alpha before import.
13. **Players.**
    - **Videos, GIFs, stickers, images:** Clip Grabber's player, with slot mode, free mode, the drag window and keyboard shortcuts. Images show as a still with a duration field, not a scrubber.
    - **Music and SFX:** an audio player with a **waveform** and the same drag window and In/Out handles. It also has:
      - **Fade in** and **Fade out** lengths, in seconds, applied as real Resolve fades you can change later
      - a **Loop** toggle, off by default
14. **Placement modes.** Same three as Clip Grabber: **Place in slot** (timeline In/Out), **Place at playhead**, **Add to Media Pool**.
15. **Duration rules.**

    | Kind | No timeline In/Out | Timeline In/Out set |
    |---|---|---|
    | Image | Default duration, 5 s (changeable in Settings) | Exactly the marked range |
    | Video, GIF, sticker | Source length, or the In/Out set in the player | Exactly the marked range, starting from the point you chose. If the clip runs out, it **repeats from its start** until the range is full; each repeat is its own timeline clip and the last one is trimmed |
    | Music, SFX | Source length, or the In/Out set in the player; fades applied | Exactly the marked range from the chosen start, fades applied. If the sound is shorter than the range: **Loop off** means it ends early and the fade-out lands at its real end, with a note saying how much is left empty. **Loop on** means it repeats like video; the fade-in is on the first piece and the fade-out on the last |

16. **Tracks.**
    - **Videos and images:** the first free video track from V2 up, as Clip Grabber does.
    - **GIFs and stickers:** the first video track that's **free across the whole range and higher than every track that has a clip in that range**, so they sit on top. A new track is added if needed.
    - **Music and SFX:** the first free audio track from A2 up, for the whole range. A new track is added if needed.
    - **Scaling.**
      - **Videos and images** follow Clip Grabber's Fill / Fit / Off setting, applied only when the shape differs from the timeline. Fill is the default.
      - **Stickers and transparent GIFs** are always placed at their **own size**, centred (Resolve's "Crop" scaling, which doesn't resize), so a small overlay is never blown up to cover the frame.
      - **Non-transparent GIFs** follow the video rule.
17. **Licence notes on import.** Every import from Open Shelf:
    - writes the licence and credit line to the Media Pool clip's **Comments** field;
    - when placed on the timeline, gets a marker at its first frame. The marker is named with the title and its note holds `Licence · Creator · Source URL · Credit line`.
      - **Red** when the item is non-commercial.
      - **Yellow** when credit is required.
      - Clip Grabber's marker colour (Settings) otherwise.
      - Markers for credit-required and non-commercial items **can't be switched off**. Plain markers follow the existing setting.
    - Items that need credit are added to the project's **Credits list**. That's a panel in Open Shelf with one line per item (deduplicated) and a **Copy all** button. It's also written as `credits.txt` in the project's download folder.
18. **Clip colour.** Each category has a clip colour, changeable in Settings. Defaults:

    | Category | Colour |
    |---|---|
    | Clip Grabber | Orange (unchanged) |
    | Music | Teal |
    | SFX | Blue |
    | Videos | Purple |
    | Images | Lime |
    | GIFs | Pink |
    | Stickers | Pink |

## Sources

| Source | Categories | How | Licence handling |
|---|---|---|---|
| [Pexels](https://www.pexels.com) | Videos, Images | API, free key | Pexels License: no credit needed |
| [Pixabay](https://pixabay.com) | Videos, Images (API). Music, SFX, GIFs (browser panel) | API, free key, plus browser panel | Pixabay Content License: no credit needed |
| [Freesound](https://freesound.org) | SFX, Music | API key. Full-quality originals need a one-time Freesound login (OAuth2); previews don't | Per item: CC0 / CC-BY / CC-BY-NC |
| [Openverse](https://openverse.org) | Images, Music, SFX | API, anonymous; registering raises the rate limit | Per item (CC licences, public domain) |
| [Wikimedia Commons](https://commons.wikimedia.org) | Videos, Images, GIFs, Music, SFX | MediaWiki API, no key | Per file, from its licence metadata |
| [NASA Image and Video Library](https://images.nasa.gov) | Videos, Images, SFX | API, no key | Public domain, with NASA's note on logos and identifiable people |
| [Internet Archive](https://archive.org) (Prelinger Archives, Musopen) | Videos, Music | API, no key | Per item, from its licence URL |
| [ccMixter](https://ccmixter.org) | Music | Query API, no key | Per item (mostly CC-BY, some CC-BY-NC) |
| [Jamendo](https://www.jamendo.com) | Music | API, free client id | Per track; many tracks are non-commercial |
| [GIPHY](https://giphy.com) | GIFs, Stickers | API, free key; "Powered by GIPHY" shown on its results | Always **Non-commercial only** |
| [Tenor](https://tenor.com) | GIFs, Stickers | Browser panel only | Always **Non-commercial only** |
| [LottieFiles](https://lottiefiles.com) | Stickers | Its free API if it holds up in testing, otherwise the browser panel | Lottie Simple License: commercial use allowed, credit recommended |

**Keys.** A **Sources** page in Settings lists each source with:
- an on/off switch
- a key field where one is needed, with a **Get a free key** link to that site's sign-up page
- a **Test** button
- the Freesound login button

Keys are stored encrypted with Electron's `safeStorage`, never as plain text in `settings.json`. A source with no key is greyed out in the search chips with "Add a key in Settings".

## Non-goals

- Adding effects (glow, blur, Blanking Fill) or transitions. Open Shelf drops the plain file in.
- **The Organizer.** It's on hold. Only its groundwork (tags in Keywords, the bin tree) is in this build.
- Textures and HDRIs (Poly Haven, ambientCG).
- Scraping any site behind its back. Sites without an API are used only through the browser panel, where you click.
- Editing audio beyond trimming, fades and looping.
- Changing Clip Grabber's under-fill behaviour. Clip Grabber still places what's available and warns; only Open Shelf loops.

## Anti-goals

- An import whose licence conditions aren't visible in Resolve. Credit-required and non-commercial items always carry their marker and Comments note.
- Anything moved, renamed or deleted in your project without asking, including the old bin.
- A placement that doesn't match what you chose, or that lands on top of existing clips.
- API keys in plain text, or a browser panel that can reach the plugin's internals or wander anywhere.
- Breaking Clip Grabber. Its tests keep passing, and its behaviour changes only where this spec says so: bins, tags, the Project/Global toggle, keywords.

## Constraints

- **Same platform:** Resolve Studio 21.1 on Windows 11, a Workflow Integration plugin running on Electron 36, sandboxed renderer, strict CSP, and every IPC handler behind `guardIpcMain`.
- **Resolve calls this build relies on.** Checked in the 21.1 API reference, and each one gets **confirmed live** before the code that depends on it:
  - Nested bins: `MediaPool.AddSubFolder(parent, name)`.
  - Bin migration: `MediaPool.MoveClips(clips, folder)`.
  - `MediaPoolItem.SetMetadata('Keywords', …)`, including the format Resolve expects for several keywords.
  - `MediaPoolItem.SetMetadata('Comments', …)`, already used.
  - `TimelineItem.SetFades({FadeIn, FadeOut})` on audio items.
  - Appending a **still image** for an exact number of frames with `AppendToTimeline` (`startFrame`/`endFrame`).
  - Appending **audio-only** media to a chosen audio track, and the frame units its `startFrame`/`endFrame` use.
  - Several appends in a row on one track, for loops, landing frame-exact with no gaps.
  - ProRes 4444 alpha compositing over a lower track.
  - Importing `.json` / `.lottie` through `MediaPool.ImportMedia`.
- **Formats Resolve may not read** are converted by ffmpeg on download:
  - Ogg/Opus/WebM audio becomes WAV.
  - WebM/OGV video becomes H.264 MP4.
  - GIFs follow goal 11.

  Clip Grabber's existing ffmpeg and NVENC/libx264 paths are reused.
- **Site rules:**
  - Pixabay asks API users to cache search results for 24 h and not to hotlink. Searches are cached and files are downloaded.
  - GIPHY requires its attribution mark where its results appear.
  - Pexels asks for a link back on its results; the source name links there.
- **Browser panel security:**
  - A separate window with its own persistent session (so a site login sticks), no preload, `contextIsolation` and `sandbox` on.
  - Navigation is limited to an allow-list per site (the site plus the CDNs it downloads from). Pop-ups open in the same panel or are blocked.
  - Downloads are accepted only from allow-listed hosts and only for media file types. Each file is checked with ffprobe before it's filed.
- **Preview hosts.** Remote previews (thumbnails, audio previews, video previews) are allowed in the CSP **per source host**, listed explicitly, never `https:` broadly. Downloaded files still play through `es-media://` only.
- **New searchable sources** need code: one adapter module per site. The adapters share one small interface:
  - `search(query, category, page, filters)` returns results.
  - `renditions(item)` returns the downloadable versions.
  - `licence(item)` normalises the item's licence.

  Adding a site later means writing one module and its tests.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| ✔ **chosen** | **A second app inside the current Editing Suite window.** Open Shelf gets its own icon on the rail and reuses the player, placement maths, queue, library, media protocol and folders. New pieces: source adapters, the browser panel, conversion, the audio player, and the shared bins and tags. | Shares everything that's tested (612 tests). Bins, tags and placement behave the same across apps. Some Clip Grabber code gets touched, so its tests must keep passing. |
| ✗ | A separate Resolve plugin for Open Shelf | Clip Grabber is untouched, but most of the code is copied. Every fix happens twice, and two plugins have to keep tags and bins in sync. |
| ✗ | One search through Openverse instead of per-site adapters | Much less to build, but no Pexels, Pixabay, GIPHY or LottieFiles, and shallower results. Works against "no cap on choice". |

## Design

### Screen flow (Open Shelf)

```
┌ Open Shelf ───────────────────────────── Editing Suite / Timeline 3 ┐
│ [ search: "whoosh"                                    ] [Search]   │
│  Music  [SFX]  Videos  Images  GIFs  Stickers      [Browse sites ▾]│
│  Sources: (Freesound) (Openverse) (Wikimedia) (NASA)  Licence: Any ▾│
│ ┌─────────┐ ┌─────────┐ ┌─────────┐ ┌─────────┐                    │
│ │ ▶ ∿∿∿∿∿ │ │ ▶ ∿∿∿∿  │ │ ▶ ∿∿∿∿∿ │ │ ▶ ∿∿∿   │  … keeps loading  │
│ │ 0:02 FS │ │ 0:01 OV │ │ 0:03 WM │ │ 0:02 FS │                    │
│ │ CC0     │ │ CC-BY   │ │ PD      │ │ NC only │                    │
│ └─────────┘ └─────────┘ └─────────┘ └─────────┘                    │
│ ● In/Out set: 01:00:04:00 → 01:00:06:12 · 2.5 s · A3               │
└────────────────────────────────────────────────────────────────────┘
```

- Clicking a card opens its detail (renditions, licence, Download + Project/Global).
- When the download finishes, the player replaces the grid, with **Back to results** keeping your scroll position.
- **Browse sites ▾** lists Pixabay Music, Pixabay SFX, Pixabay GIFs, Tenor and LottieFiles. Each opens the browser panel.
- The queue and a **Credits** button sit below the grid, as Clip Grabber's queue does.

### Library entries

Library entries gain these fields. Existing Clip Grabber entries are read as `app: 'clip-grabber', kind: 'broll'`.
- `app`
- `kind` (`broll` / `music` / `sfx` / `video` / `image` / `gif` / `sticker`)
- `source`
- `sourceId`
- `sourceUrl`
- `creator`
- `licence`: `{ code, name, url, creditRequired, commercialOk, derivativesOk, creditLine }`
- `hasAlpha`
- `width`, `height`
- `location`: `project` / `global`

Downloading the same `source + sourceId + rendition` again reuses the existing file, as Clip Grabber's cache does.

### Settings additions

- **Tags:** the tag list, and the default tags per category.
- **Folders:** save to Project or Global by default, and the global folder root.
- **Images:** default image duration, 5 s.
- **Audio:** default fades, Music in 0 s / out 1 s and SFX 0 / 0.
- **Clip colours:** one per category.
- **Licences:** hide non-commercial results (off by default).
- **Sources:** the Sources page described above.

The old **Media Pool bin** name setting is retired, since the bin tree is fixed.

## Calls I made (please check)

1. Sources come from the list above. Poly Haven and ambientCG are dropped because textures and HDRIs aren't in your list.
2. Non-commercial results are **shown** by default with a red badge. A setting hides them.
3. Licence markers for credit-required and non-commercial items **can't be switched off**.
4. Marker colours: **red** for non-commercial, **yellow** for credit required.
5. Per-category clip colours as listed. Clip Grabber stays Orange.
6. Stickers and GIFs go **above** everything in the range. Videos and images use Clip Grabber's "first free from V2" rule.
7. Looping repeats from the **start of the clip**, not from the point you chose. Each repeat is a separate timeline clip.
8. Converted GIFs and stickers keep **only the converted file**, not the original.
9. Global-folder files are **used in place**, not copied into the project.
10. The old `YouTube B-Roll` bin is moved only after you say yes, once per project.
11. Clip Grabber files already on disk stay where they are; only the Resolve bin changes.
12. A `credits.txt` is written next to the project's downloads, alongside the in-app Credits list.
13. API keys are encrypted with `safeStorage`.
14. The Resolve checks listed in Constraints run first. If a check fails, the plan adapts before UI work. For example, if Lottie import fails, Lottie files are rendered to ProRes 4444.
15. Same look as the suite, with a mockup checkpoint before the UI is built, as in v1 and v2.
16. **Tags:** the Settings list is suggestions and defaults, and free-text tags still work. Keywords stay in sync in the open project, and other projects catch up when opened. The suite never removes Keywords you typed yourself.
17. **Folders mirror the bins:** `<base>\Clip Grabber\`, `<base>\Open Shelf\<Category>\`. A folder you picked with **Change** (like `E:\`) becomes the base, so new Clip Grabber downloads there land in `E:\Clip Grabber\`. Existing files don't move.
18. **Stickers and transparent GIFs keep their own size.** Videos and images use the Fill/Fit/Off setting.
19. **Real waveforms on cards** only where the source provides waveform data. Other sources show a placeholder until downloaded.
20. **Clip Grabber stores the YouTube licence** and adds it to its existing marker note and Comments. Its marker behaviour otherwise doesn't change.

## Left to the builder

- Module split and IPC names.
- Each adapter's request and paging details within each site's terms, and its result caching.
- ffmpeg command lines for the conversions and waveforms.
- How results are interleaved and de-duplicated across sources.
- The exact allow-lists for the browser panel and the CSP preview hosts.
- The exact layout, within the mockup checkpoint.
