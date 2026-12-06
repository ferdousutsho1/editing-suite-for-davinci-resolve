'use strict';

// Open Shelf IPC: search, detail, downloads, captures, placement, credits, API keys and the
// Freesound login. Every channel is guarded (the sender must be the UI page) and every
// argument is checked here. Keys never leave the main process (replies say only hasKey).
// The renderer gets only URLs on an adapter's previewHosts (the page's CSP), and names
// results, renditions and captures by the ids handed out here. Main process only.

const nodeFs = require('fs');
const path = require('path');
const { guardIpcMain } = require('../../core/ipc-guard');
const { projectBase, suiteFolder } = require('../../core/paths');
const { OPEN_SHELF_IDS } = require('../../core/categories');
const { cleanPlaceRequest } = require('../clip-grabber/ipc');
const registry = require('./sources');
const { createShelfPlacer } = require('./placer');
const { createCredits, lineFor } = require('./credits');
const { classify } = require('./licence');
const { BROWSE_SITES, openBrowse: realOpenBrowse } = require('./browse');
const capture = require('./capture');
const { licenceFor } = require('./service');
const { LIB_PATH: LOTTIE_LIB_PATH } = require('./lottie-render');

const MAX_QUERY = 200;
const MAX_ID = 200;
const MAX_RENDITION_ID = 500;
const MAX_TEXT = 200;
const MAX_CREDIT_LINE = 500;
const MAX_KEY = 500;
const MAX_URL = 2000;
const MAX_PEAKS = 4000;
const MAX_FADE_SEC = 30;
const MAX_STILL_SEC = 3600;
const WAVEFORM_CONCURRENCY = 2;
const LOCATIONS = ['project', 'global'];
const BADGES = ['free', 'credit', 'nc'];
const ORIENTATIONS = ['landscape', 'portrait', 'square'];
const FILTER_KEYS = ['badge', 'minSec', 'maxSec', 'orientation'];
const PREVIEW_KINDS = ['video', 'audio', 'image'];
const CAPTURE_ID = /^[0-9a-f-]{36}$/;
const LICENCE_CODE = /^[a-z0-9+-]{1,40}$/;
// Internet Archive previews redirect to per-node hosts (ia800...us.archive.org) that are
// outside the CSP, so they are dropped here (controller ruling R15).
const NO_PREVIEW_SOURCES = new Set(['archive']);

const MSG = {
  EMPTY_QUERY: 'Type something to search.',
  QUERY_TOO_LONG: 'That search is too long.',
  BAD_SEARCH: 'Invalid search request',
  BAD_RESULT_ID: 'Invalid result id',
  BAD_DOWNLOAD: 'Invalid download request',
  BAD_CAPTURE: 'Invalid capture request',
  BAD_PLACE: 'Invalid place request',
  BAD_KEY: 'Invalid key request',
  BAD_LINK: 'Invalid link request',
  EXPIRED: 'That result has expired — search again.',
  RENDITION_UNKNOWN: "That version of the file isn't offered any more — search again.",
  CAPTURE_MISSING: 'The captured file is gone. Capture it again.',
  UNKNOWN_SITE: 'Unknown site.',
  LOTTIE_UNAVAILABLE: "LottieFiles isn't available yet: the Lottie renderer isn't installed.",
  NO_WAVEFORM: 'No waveform for this result.',
  WAVEFORM_FAILED: "Couldn't load the waveform.",
  NO_LINK: 'No link to open.',
  NO_PROJECT: 'Open a project in Resolve first.',
  NO_CREDITS_FILE: "There's no credits.txt for this project yet.",
  ENCRYPTION: "Keys can't be saved: Windows encryption isn't available.",
};
const TEST_MESSAGES = { RATE_LIMITED: 'Rate limited — try again in a minute', KEY_REJECTED: 'Key rejected', TIMEOUT: 'Took too long', NO_KEY: 'Add a key first.' };
const LOGIN_MESSAGES = {
  NO_KEY: 'Add your Freesound client id and secret first.',
  LOGIN_CANCELLED: 'Login cancelled.',
  KEY_REJECTED: 'Freesound refused the login. Check the client id and secret.',
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isId = (v, max = MAX_ID) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isSeconds = (v, max = Infinity) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const text = (v, max = MAX_TEXT) => (typeof v === 'string' ? v.slice(0, max) : '');
const https = (v) => (typeof v === 'string' && v.startsWith('https://') ? v : '');
const fail = (message) => { throw new Error(message); };

// Runs at most `max` tasks at once; the rest wait their turn.
function createLimiter(max) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= max || !waiting.length) return;
    active += 1;
    const { fn, resolve, reject } = waiting.shift();
    Promise.resolve().then(fn).then(resolve, reject).finally(() => { active -= 1; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { waiting.push({ fn, resolve, reject }); next(); });
}

// An https URL on one of the adapters' previewHosts (the CSP's list), else null.
function previewUrlCheck(sources) {
  const hosts = new Set(sources.flatMap((s) => s.previewHosts || []).map((h) => String(h).toLowerCase()));
  return (url) => {
    if (typeof url !== 'string' || !url.startsWith('https://') || url.length > MAX_URL) return null;
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && !u.port && !u.username && !u.password && hosts.has(u.hostname.toLowerCase()) ? url : null;
    } catch {
      return null;
    }
  };
}

// R11a: the query, category, sourceIds, filters and cursor, each of the right type and
// nothing else, or "Invalid search request".
function cleanSearchRequest(req, sources) {
  if (!isObject(req) || typeof req.query !== 'string') fail(MSG.BAD_SEARCH);
  const query = req.query.trim();
  if (!query) fail(MSG.EMPTY_QUERY);
  if (query.length > MAX_QUERY) fail(MSG.QUERY_TOO_LONG);
  if (!OPEN_SHELF_IDS.includes(req.category)) fail(MSG.BAD_SEARCH);
  const ids = sources.map((s) => s.id);
  const out = { query, category: req.category, filters: {} };
  if (req.sourceIds != null) {
    const list = req.sourceIds;
    if (!Array.isArray(list) || list.length > ids.length || !list.every((id) => ids.includes(id))) fail(MSG.BAD_SEARCH);
    out.sourceIds = [...new Set(list)];
  }
  if (req.filters != null) {
    if (!isObject(req.filters)) fail(MSG.BAD_SEARCH);
    for (const [key, v] of Object.entries(req.filters)) {
      if (!FILTER_KEYS.includes(key)) fail(MSG.BAD_SEARCH);
      if (v == null) continue;
      if (key === 'badge') {
        const list = Array.isArray(v) ? v : [v];
        if (list.length > BADGES.length || !list.every((b) => BADGES.includes(b))) fail(MSG.BAD_SEARCH);
        out.filters.badge = Array.isArray(v) ? [...new Set(list)] : v;
      } else if (key === 'orientation') {
        if (!ORIENTATIONS.includes(v)) fail(MSG.BAD_SEARCH);
        out.filters.orientation = v;
      } else {
        if (!isSeconds(v)) fail(MSG.BAD_SEARCH);
        out.filters[key] = v;
      }
    }
  }
  if (req.cursor != null) {
    if (!isObject(req.cursor)) fail(MSG.BAD_SEARCH);
    out.cursor = {};
    for (const [id, st] of Object.entries(req.cursor)) {
      if (!ids.includes(id) || !isObject(st)) fail(MSG.BAD_SEARCH);
      const keys = Object.keys(st).sort().join(',');
      if (keys === 'done' && st.done === true) out.cursor[id] = { done: true };
      else if (keys === 'page,skip' && Number.isSafeInteger(st.page) && st.page >= 1 && Number.isSafeInteger(st.skip) && st.skip >= 0) {
        out.cursor[id] = { page: st.page, skip: st.skip };
      } else fail(MSG.BAD_SEARCH);
    }
  }
  return out;
}

// What a card needs, with only preview-host URLs in it. Links out (source and creator
// pages) are flags: openshelf:openLink opens them by resultId.
function cardView(item, okUrl) {
  const p = item.preview;
  const preview = isObject(p) && PREVIEW_KINDS.includes(p.kind) && !NO_PREVIEW_SOURCES.has(item.source) && okUrl(p.url)
    ? { kind: p.kind, url: p.url } : null;
  const l = item.licence;
  return {
    resultId: `${item.source}:${item.sourceId}`,
    source: String(item.source), sourceId: String(item.sourceId), category: item.category,
    title: text(item.title), creator: text(item.creator),
    thumbnail: okUrl(item.thumbnail), preview, waveform: waveformView(item.waveform, okUrl),
    duration: num(item.duration), width: num(item.width), height: num(item.height),
    licence: isObject(l) ? {
      code: String(l.code), name: text(l.name), creditRequired: !!l.creditRequired, commercialOk: !!l.commercialOk,
      derivativesOk: !!l.derivativesOk, creditLine: text(l.creditLine, MAX_CREDIT_LINE),
    } : null,
    links: { source: !!https(item.sourceUrl), creator: !!https(item.creatorUrl), licence: !!(isObject(l) && https(l.url)) },
  };
}

function waveformView(w, okUrl) {
  if (!isObject(w)) return null;
  if (w.kind === 'image') return okUrl(w.url) ? { kind: 'image', url: w.url } : null;
  if (w.kind === 'peaks' && Array.isArray(w.peaks)) return { kind: 'peaks', peaks: cleanPeaks(w.peaks) };
  if (w.kind === 'lazy') return { kind: 'lazy' };
  return null;
}

const cleanPeaks = (list) => (Array.isArray(list) ? list : []).filter((n) => num(n) !== null).slice(0, MAX_PEAKS);

const renditionView = (r) => ({
  id: String(r.id), label: text(r.label), ext: text(r.ext, 10), width: num(r.width), height: num(r.height),
  fps: num(r.fps), sizeBytes: num(r.sizeBytes), auth: r.auth === 'freesound' ? 'freesound' : null,
});

// A queue job as the renderer sees it: the finished job's file path stays here.
function jobView(state) {
  const { result, ...rest } = state || {};
  return rest;
}

// licence.js's named licences (pexels, tenor, unknown...) and Creative Commons codes (by, cc0...).
const isLicenceCode = (code) => typeof code === 'string' && LICENCE_CODE.test(code)
  && (code === 'unknown' || licenceFor(code).code !== 'unknown');

// The names the user gave a capture or a pasted link, or null.
function cleanCaptureMeta(req) {
  const { category, title, creator, licenceCode, creditLine, location } = req;
  const optional = (v, max) => v == null || (typeof v === 'string' && v.length <= max);
  if (!OPEN_SHELF_IDS.includes(category) || typeof title !== 'string' || title.length > MAX_TEXT) return null;
  if (!optional(creator, MAX_TEXT) || !optional(creditLine, MAX_CREDIT_LINE) || !isLicenceCode(licenceCode)) return null;
  if (location !== undefined && !LOCATIONS.includes(location)) return null;
  return {
    category, location,
    meta: { title: title.trim(), creator: (creator || '').trim(), licenceCode, creditLine: (creditLine || '').trim() },
  };
}

function cleanShelfPlaceRequest(req) {
  const base = cleanPlaceRequest(req);
  if (!base) return null;
  const { withAudio, ...out } = base;
  const { durationSec, loop, fadeInSec, fadeOutSec } = req;
  if (durationSec !== undefined) {
    if (!(isSeconds(durationSec, MAX_STILL_SEC) && durationSec > 0)) return null;
    out.durationSec = durationSec;
  }
  if (loop !== undefined) {
    if (typeof loop !== 'boolean') return null;
    out.loop = loop;
  }
  for (const [k, v] of [['fadeInSec', fadeInSec], ['fadeOutSec', fadeOutSec]]) {
    if (v === undefined) continue;
    if (!isSeconds(v, MAX_FADE_SEC)) return null;
    out[k] = v;
  }
  return out;
}

// The shelf queue's runJob. A pasted link is downloaded into the shared captures first
// (inside the job, so it can be cancelled and shows progress), then filed like a capture.
// A capture whose job fails (not cancelled) keeps its file: it is held again, with what
// the user typed, and offered again through onRecaptured({captureId, suggested, error}).
function createShelfJobRunner({ service, captures, capturesDir, pasteLink = capture.pasteLink, onRecaptured, fs = nodeFs }) {
  function holdAgain(job, err, signal) {
    if ((err && err.message === 'CANCELLED') || (signal && signal.aborted)) return;
    const file = job.capture && job.capture.file;
    if (typeof file !== 'string' || !capturesDir) return;
    if (path.dirname(path.resolve(file)).toLowerCase() !== path.resolve(capturesDir).toLowerCase() || !fs.existsSync(file)) return;
    const meta = job.meta || {};
    const suggested = { ...(job.capture.suggested || {}) };
    if (meta.title) suggested.title = meta.title;
    if (meta.creator) suggested.creator = meta.creator;
    if (job.category) suggested.category = job.category;
    if (meta.licenceCode) suggested.licenceCode = meta.licenceCode;
    try {
      const captureId = captures.add(file, suggested);
      if (onRecaptured) onRecaptured({ captureId, suggested, error: String((err && err.message) || err) });
    } catch (e) {
      console.error('Editing Suite: holding a failed capture again failed', e);
    }
  }

  async function fileCapture(job, opts) {
    try {
      return await service.runJob(job, opts);
    } catch (err) {
      holdAgain(job, err, opts.signal);
      throw err;
    }
  }

  return async function runJob(job, opts = {}) {
    if (!job.paste) return job.capture ? fileCapture(job, opts) : service.runJob(job, opts);
    const { signal, onProgress } = opts;
    const started = Date.now();
    const meta = job.meta || {};
    const captureId = await pasteLink({
      url: job.paste.url, category: job.category, title: meta.title, creator: meta.creator, captures, capturesDir, signal,
      onProgress: ({ received, total }) => {
        if (!onProgress) return;
        const sec = (Date.now() - started) / 1000;
        const speedBps = sec > 0 ? Math.round(received / sec) : null;
        onProgress({
          phase: 'downloading',
          percent: total ? Math.min(100, Math.round((received / total) * 1000) / 10) : null,
          speedBps,
          etaSec: total && speedBps ? Math.round((total - received) / speedBps) : null,
        });
      },
    });
    const taken = captures.take(captureId);
    if (!taken) throw Object.assign(new Error(MSG.CAPTURE_MISSING), { code: 'CAPTURE_MISSING' });
    const { paste, ...rest } = job;
    return fileCapture({ ...rest, capture: taken }, opts);
  };
}

/**
 * Registers the openshelf:*, secrets:* and freesound:* channels.
 * deps: bridge, settings, library, aggregator, secrets, freesoundAuth, queue (the shelf queue),
 *   captures + capturesDir (the ones shared with the service), http (createHttp: waveforms, key tests),
 *   shell {openExternal}, getWindow, allowedSenderUrl,
 *   browseWindow {createWindow, getSession, openExternal, showContextMenu} for the browser panel,
 *   optional: sources (default the registry), placer, credits, openBrowse, fs.
 */
function registerOpenShelfIpc(rawIpcMain, deps) {
  const ipcMain = guardIpcMain(rawIpcMain, deps.allowedSenderUrl);
  const {
    bridge, settings, library, aggregator, secrets, freesoundAuth, queue, captures, capturesDir, http, shell, getWindow,
  } = deps;
  const sources = deps.sources || registry;
  const fs = deps.fs || nodeFs;
  const credits = deps.credits || createCredits();
  const openBrowse = deps.openBrowse || realOpenBrowse;
  const okUrl = previewUrlCheck(sources);
  const limitWaveform = createLimiter(WAVEFORM_CONCURRENCY);
  const adapterById = (id) => (typeof id === 'string' ? sources.find((s) => s.id === id) || null : null);
  const keyed = (id) => { const a = adapterById(id); return a && !a.browseOnly && Array.isArray(a.keyFields) && a.keyFields.length ? a : null; };

  const send = (channel, payload) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  };

  // ---- where files go: the same rules as Clip Grabber (R22: the placer gets the base)
  const overrideFor = (ctx, state) => (ctx.projectName == null ? undefined : (state.projectFolders || {})[ctx.projectName]);
  const projectBaseFor = (ctx, state) => projectBase({
    projectName: ctx.projectName, projectMediaLocation: ctx.projectMediaLocation, override: overrideFor(ctx, state), globalRoot: state.globalRoot,
  });

  // Read at the click, before anything slow, as grabber:download does.
  async function destination(category, askedLocation) {
    const ctx = await bridge.getContext();
    const state = settings.get();
    const location = askedLocation || (LOCATIONS.includes(state.saveTo) ? state.saveTo : 'project');
    const base = location === 'global' ? state.sharedRoot : projectBaseFor(ctx, state);
    return { category, location, destDir: suiteFolder(base, category), projectName: ctx.projectName ?? null };
  }

  const placer = deps.placer || createShelfPlacer({
    bridge, library, settings, credits,
    fs: { existsSync: fs.existsSync, mkdirSync: fs.mkdirSync, copyFile: fs.promises.copyFile, link: fs.promises.link, unlink: fs.promises.unlink },
    destinationFor: (ctx) => projectBaseFor(ctx, settings.get()),
    getContext: () => bridge.getContext(),
  });

  // ---- sources and search

  function sourceView(a) {
    const state = (settings.get().sources || {})[a.id];
    const keyFields = Array.isArray(a.keyFields) ? a.keyFields.slice() : [];
    const out = {
      id: a.id, name: a.name, categories: (a.categories || []).slice(), keyFields,
      requiredKeys: Array.isArray(a.requiredKeys) ? a.requiredKeys.slice() : keyFields.slice(),
      hasKey: Object.fromEntries(keyFields.map((f) => [f, !!secrets.has(a.id, f)])),
      enabled: !(state && state.enabled === false), keyUrl: https(a.keyUrl), browseOnly: !!a.browseOnly, attribution: a.attribution || null,
    };
    if (a.id === 'freesound' && freesoundAuth) out.loggedIn = !!freesoundAuth.loggedIn();
    return out;
  }
  ipcMain.handle('openshelf:sources', () => sources.map(sourceView));

  ipcMain.handle('openshelf:search', async (_e, req) => {
    const r = await aggregator.search(cleanSearchRequest(req, sources));
    return { items: r.items.map((i) => cardView(i, okUrl)), cursor: r.cursor, status: r.status };
  });

  function resultOrThrow(resultId) {
    if (!isId(resultId)) fail(MSG.BAD_RESULT_ID);
    return aggregator.result(resultId) || fail(MSG.EXPIRED);
  }

  ipcMain.handle('openshelf:detail', (_e, resultId) => {
    const r = resultOrThrow(resultId);
    return { result: cardView(r, okUrl), renditions: (r.renditions || []).filter(isObject).map(renditionView) };
  });

  ipcMain.handle('openshelf:waveform', async (_e, resultId) => {
    const r = resultOrThrow(resultId);
    const adapter = adapterById(r.source);
    if (!isObject(r.waveform) || r.waveform.kind !== 'lazy' || !adapter || typeof adapter.waveform !== 'function') fail(MSG.NO_WAVEFORM);
    try {
      return { peaks: cleanPeaks(await limitWaveform(() => adapter.waveform({ sourceId: r.sourceId, http }))) };
    } catch (err) {
      console.error('Editing Suite: loading a waveform failed', err && err.code);
      throw new Error(MSG.WAVEFORM_FAILED);
    }
  });

  // ---- downloads

  ipcMain.handle('openshelf:download', async (_e, req) => {
    const { resultId, renditionId, location } = isObject(req) ? req : {};
    if (!isId(resultId) || !isId(renditionId, MAX_RENDITION_ID) || (location !== undefined && !LOCATIONS.includes(location))) fail(MSG.BAD_DOWNLOAD);
    const r = aggregator.result(resultId) || fail(MSG.EXPIRED);
    if (!(r.renditions || []).some((x) => x && x.id === renditionId)) fail(MSG.RENDITION_UNKNOWN);
    const dest = await destination(r.category, location);
    return queue.add({ resultId, renditionId, title: text(r.title), thumbnail: okUrl(r.thumbnail), ...dest });
  });

  ipcMain.handle('openshelf:cancel', (_e, id) => { if (isId(id)) queue.cancel(id); });
  ipcMain.handle('openshelf:list', () => queue.list().map(jobView));
  queue.on('update', (jobs) => send('openshelf:jobs', jobs.map(jobView)));

  // ---- the browser panel, captures and paste-a-link

  // A site the browser panel can't use yet: LottieFiles needs the vendored Lottie renderer.
  const lottieLibPath = deps.lottieLibPath || LOTTIE_LIB_PATH;
  const siteAvailable = (id) => id !== 'lottiefiles' || fs.existsSync(lottieLibPath);
  // The ids of the sites the Browse menu offers (ids only, never paths).
  ipcMain.handle('openshelf:browseSites', () => Object.keys(BROWSE_SITES).filter(siteAvailable));

  ipcMain.handle('openshelf:browse', (_e, siteId) => {
    if (typeof siteId !== 'string' || !has(BROWSE_SITES, siteId)) fail(MSG.UNKNOWN_SITE);
    if (!siteAvailable(siteId)) fail(MSG.LOTTIE_UNAVAILABLE);
    openBrowse(siteId, {
      ...(deps.browseWindow || {}), captures, capturesDir,
      toast: (message) => send('openshelf:toast', { message: String(message) }),
      onCaptured: ({ captureId, suggested }) => send('openshelf:captured', { captureId, suggested }),
    });
  });

  // Discard in the capture dialog: the capture is let go of, and its file deleted when it
  // is one of ours (directly in capturesDir). Never a path from the renderer.
  ipcMain.handle('openshelf:discard', async (_e, captureId) => {
    if (typeof captureId !== 'string' || !CAPTURE_ID.test(captureId)) fail(MSG.BAD_CAPTURE);
    const taken = captures.take(captureId);
    if (!taken || typeof taken.file !== 'string') return { discarded: false };
    const file = path.resolve(taken.file);
    if (path.dirname(file).toLowerCase() !== path.resolve(capturesDir).toLowerCase()) return { discarded: false };
    try {
      await fs.promises.rm(file, { force: true });
    } catch (err) {
      console.error('Editing Suite: deleting a discarded capture failed', err && err.code);
      return { discarded: false };
    }
    return { discarded: true };
  });

  ipcMain.handle('openshelf:ingest', async (_e, req) => {
    const clean = isObject(req) && typeof req.captureId === 'string' && CAPTURE_ID.test(req.captureId) ? cleanCaptureMeta(req) : null;
    if (!clean) fail(MSG.BAD_CAPTURE);
    const dest = await destination(clean.category, clean.location);
    const taken = captures.take(req.captureId) || fail(MSG.CAPTURE_MISSING);
    return queue.add({ capture: taken, meta: clean.meta, title: clean.meta.title || text(taken.suggested && taken.suggested.title), ...dest });
  });

  ipcMain.handle('openshelf:pasteLink', async (_e, req) => {
    const clean = isObject(req) && typeof req.url === 'string' && req.url.length <= MAX_URL ? cleanCaptureMeta(req) : null;
    if (!clean) fail(MSG.BAD_CAPTURE);
    // The same checks pasteLink makes, up front so the answer comes now and not as a failed job.
    let u;
    try { u = new URL(req.url.trim()); } catch { fail(capture.MESSAGES.BAD_URL); }
    if (u.protocol !== 'https:') fail(capture.MESSAGES.NOT_HTTPS);
    if (capture.isPrivateHost(u.hostname)) fail(capture.MESSAGES.PRIVATE_ADDRESS);
    if (!capture.mediaExt(u.pathname)) fail(capture.MESSAGES.NOT_MEDIA);
    const dest = await destination(clean.category, clean.location);
    return queue.add({ paste: { url: u.toString() }, meta: clean.meta, title: clean.meta.title || capture.titleFromUrl(u), ...dest });
  });

  // ---- placement and credits

  ipcMain.handle('openshelf:place', (_e, req) => {
    const clean = cleanShelfPlaceRequest(req);
    if (!clean) fail(MSG.BAD_PLACE);
    return placer.place(clean);
  });

  const libraryEntries = () => {
    try {
      if (typeof library.entries === 'function') return library.entries();
      return typeof library.list === 'function' ? library.list({}) : [];
    } catch (err) {
      console.error('Editing Suite: reading the library for credits failed', err);
      return [];
    }
  };
  const sourceName = (id) => (adapterById(id) && adapterById(id).name) || (has(BROWSE_SITES, id) ? BROWSE_SITES[id].title : String(id || ''));

  // The project's credit lines, each with the category of the library entry it came from
  // (when one has that exact line), and the non-commercial items placed in this project
  // (Open Shelf entries of this project with an nc badge that were placed: lastUsedAt).
  ipcMain.handle('openshelf:credits', async () => {
    const ctx = await bridge.getContext();
    if (ctx.projectName == null) return { baseDir: null, lines: [], nonCommercial: [] };
    const baseDir = projectBaseFor(ctx, settings.get());
    const texts = await credits.list(baseDir);
    const shelf = libraryEntries().filter((e) => isObject(e) && OPEN_SHELF_IDS.includes(e.kind) && isObject(e.licence));
    const categoryOf = new Map();
    for (const e of shelf) {
      const line = lineFor(e);
      if (line && !categoryOf.has(line)) categoryOf.set(line, e.kind);
    }
    return {
      baseDir,
      lines: texts.map((t) => ({ text: t, category: categoryOf.get(t) || null })),
      nonCommercial: shelf
        .filter((e) => e.project === ctx.projectName && e.lastUsedAt && classify(e.licence).badge === 'nc')
        .map((e) => ({ title: text(e.title), source: sourceName(e.source) })),
    };
  });

  // "Show credits.txt": this project's file in Explorer. The path is worked out here.
  ipcMain.handle('openshelf:revealCredits', async () => {
    const ctx = await bridge.getContext();
    if (ctx.projectName == null) fail(MSG.NO_PROJECT);
    const file = path.join(projectBaseFor(ctx, settings.get()), 'credits.txt');
    if (!fs.existsSync(file)) fail(MSG.NO_CREDITS_FILE);
    shell.showItemInFolder(file);
  });

  // A licence's page: from the cached search result, or from the library entry (R24).
  function licenceUrl(resultId, entryId) {
    let holder;
    if (resultId !== undefined) holder = resultOrThrow(resultId);
    else if (isId(entryId)) holder = library.get(entryId);
    else fail(MSG.BAD_LINK);
    return holder && isObject(holder.licence) ? holder.licence.url : null;
  }
  // https only, and a real URL (not just the prefix).
  const openable = (url) => {
    if (!https(url) || url.length > MAX_URL) return false;
    try { return new URL(url).protocol === 'https:'; } catch { return false; }
  };

  // Pages the user may open in their own browser: a result's source or creator page, a
  // source's "get a key" page, the licence of a result or library entry. Named by id; only https.
  ipcMain.handle('openshelf:openLink', (_e, req) => {
    const { link, resultId, sourceId, entryId } = isObject(req) ? req : {};
    let url;
    if (link === 'source' || link === 'creator') {
      const r = resultOrThrow(resultId);
      url = link === 'source' ? r.sourceUrl : r.creatorUrl;
    } else if (link === 'key' && adapterById(sourceId)) {
      url = adapterById(sourceId).keyUrl;
    } else if (link === 'licence') {
      url = licenceUrl(resultId, entryId);
    } else fail(MSG.BAD_LINK);
    if (!openable(url)) fail(MSG.NO_LINK);
    return shell.openExternal(url).then(() => undefined);
  });

  // ---- API keys

  ipcMain.handle('secrets:set', (_e, req) => {
    const { sourceId, field, value } = isObject(req) ? req : {};
    const a = keyed(sourceId);
    if (!a || !a.keyFields.includes(field) || typeof value !== 'string' || !value.trim() || value.length > MAX_KEY) fail(MSG.BAD_KEY);
    try {
      secrets.set(sourceId, field, value.trim());
    } catch (err) {
      if (err && err.message === 'Encryption unavailable') fail(MSG.ENCRYPTION);
      throw new Error("The key couldn't be saved.");
    }
    return { hasKey: true };
  });

  ipcMain.handle('secrets:clear', (_e, sourceId) => {
    if (!keyed(sourceId)) fail(MSG.BAD_KEY);
    secrets.clear(sourceId);
  });

  // One search for "test", straight past the http cache: a changed key must really be tried.
  ipcMain.handle('secrets:test', async (_e, sourceId) => {
    const a = keyed(sourceId);
    if (!a || typeof a.search !== 'function') fail(MSG.BAD_KEY);
    const required = Array.isArray(a.requiredKeys) ? a.requiredKeys : a.keyFields;
    if (required.some((f) => !secrets.has(a.id, f))) return { ok: false, message: TEST_MESSAGES.NO_KEY };
    const uncached = { ...http, getJson: (url, opts = {}) => http.getJson(url, { ...opts, cache: false }) };
    try {
      await a.search({ query: 'test', category: a.categories[0], page: 1, filters: {}, secrets, http: uncached });
      return { ok: true, message: 'Works.' };
    } catch (err) {
      return { ok: false, message: TEST_MESSAGES[err && err.code] || `Couldn't reach ${a.name}` };
    }
  });

  // ---- Freesound login (the original files need it)

  ipcMain.handle('freesound:login', async () => {
    try {
      await freesoundAuth.login();
    } catch (err) {
      throw new Error(LOGIN_MESSAGES[err && err.code] || "Couldn't log in to Freesound.");
    }
    return { loggedIn: true };
  });

  ipcMain.handle('freesound:logout', async () => {
    await freesoundAuth.logout();
    return { loggedIn: false };
  });
}

module.exports = {
  registerOpenShelfIpc, createShelfJobRunner, createLimiter, cleanSearchRequest, cardView, previewUrlCheck,
};
