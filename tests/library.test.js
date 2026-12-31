'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLibrary, openLibrary, migrateSettingsHistory, normalizeTags, entryKey } = require('../plugin/core/library');

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-lib-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Deterministic ids and a clock that moves forward one second per call.
function make(dir, extra = {}) {
  let n = 0;
  let t = Date.UTC(2026, 0, 1);
  return createLibrary(dir, Object.assign({
    exists: () => true,
    now: () => new Date((t += 1000)).toISOString(),
    newId: () => 'id' + (++n),
  }, extra));
}

function fields(i, extra) {
  return Object.assign({
    videoId: 'v' + i,
    url: 'https://youtu.be/v' + i,
    title: 'Title ' + i,
    channel: 'Channel ' + i,
    thumbnail: 'th' + i,
    duration: 60 + i,
    height: 1080,
    fps: 24,
    codec: 'h264',
    path: 'D:\\clips\\' + i + '.mp4',
    project: 'P',
  }, extra);
}

test('add then get', () => withDir((dir) => {
  const lib = make(dir);
  const e = lib.add(fields(1));
  assert.equal(e.id, 'id1');
  assert.deepEqual(e.tags, []);
  assert.equal(e.lastUsedAt, null);
  assert.equal(typeof e.addedAt, 'string');
  assert.equal(e.missing, false);
  assert.deepEqual(lib.get('id1'), e);
  assert.equal(lib.get('nope'), null);
  // persisted: a new instance sees it, without the computed "missing"
  const again = make(dir).get('id1');
  assert.equal(again.title, 'Title 1');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8')).entries[0].missing, undefined);
  assert.equal(fs.existsSync(path.join(dir, 'library.json.tmp')), false);
}));

test('add with the same path (case-insensitive) updates instead of duplicating', () => withDir((dir) => {
  const lib = make(dir);
  const a = lib.add(fields(1));
  lib.setTags(a.id, ['keep']);
  const b = lib.add(fields(1, { path: 'd:\\CLIPS\\1.MP4', title: 'Renamed', height: 720 }));
  assert.equal(b.id, a.id);
  assert.equal(b.title, 'Renamed');
  assert.equal(b.height, 720);
  assert.deepEqual(b.tags, ['keep']);
  assert.equal(lib.list().length, 1);
}));

test('list is newest first by addedAt', () => withDir((dir) => {
  const lib = make(dir);
  lib.add(fields(1));
  lib.add(fields(2));
  lib.add(fields(3));
  assert.deepEqual(lib.list().map((e) => e.videoId), ['v3', 'v2', 'v1']);
  // re-adding the first path with a fresh addedAt moves it to the top
  lib.add(fields(1, { addedAt: '2030-01-01T00:00:00.000Z' }));
  assert.deepEqual(lib.list().map((e) => e.videoId), ['v1', 'v3', 'v2']);
}));

test('list filters: query, project, height, tag', () => withDir((dir) => {
  const lib = make(dir);
  lib.add(fields(1, { title: 'Rainy Window', channel: 'Moods', project: 'A', height: 1080 }));
  const two = lib.add(fields(2, { title: 'City Timelapse', channel: 'Urban Films', project: 'B', height: 2160 }));
  lib.add(fields(3, { title: 'Forest', channel: 'Moods', project: 'A', height: 720 }));
  lib.setTags(two.id, ['Night', 'city']);
  const vids = (q) => lib.list(q).map((e) => e.videoId).sort();
  assert.deepEqual(vids({ query: 'rainy' }), ['v1']);
  assert.deepEqual(vids({ query: 'MOODS' }), ['v1', 'v3']);
  assert.deepEqual(vids({ query: 'zzz' }), []);
  assert.deepEqual(vids({ project: 'A' }), ['v1', 'v3']);
  assert.deepEqual(vids({ height: 2160 }), ['v2']);
  assert.deepEqual(vids({ tag: 'NIGHT' }), ['v2']);
  assert.deepEqual(vids({ project: 'A', height: 720 }), ['v3']);
  assert.deepEqual(vids({}), ['v1', 'v2', 'v3']);
  assert.deepEqual(vids(), ['v1', 'v2', 'v3']);
}));

test('list marks missing files', () => withDir((dir) => {
  const gone = new Set(['D:\\clips\\2.mp4']);
  const lib = make(dir, { exists: (p) => !gone.has(p) });
  lib.add(fields(1));
  lib.add(fields(2));
  const byVid = Object.fromEntries(lib.list().map((e) => [e.videoId, e.missing]));
  assert.deepEqual(byVid, { v1: false, v2: true });
  assert.equal(lib.get('id2').missing, true);
}));

test('setTags trims, de-duplicates case-insensitively and drops empties', () => withDir((dir) => {
  const lib = make(dir);
  const e = lib.add(fields(1));
  const out = lib.setTags(e.id, ['  Sky ', 'sky', 'SKY', '', '   ', 'Sea']);
  assert.deepEqual(out.tags, ['Sky', 'Sea']);
  assert.deepEqual(make(dir).get(e.id).tags, ['Sky', 'Sea']);
}));

test('setTags rejects invalid input', () => withDir((dir) => {
  const lib = make(dir);
  const e = lib.add(fields(1));
  const many = Array.from({ length: 21 }, (_, i) => 't' + i);
  assert.throws(() => lib.setTags(e.id, many), { message: 'Invalid tags' });
  assert.throws(() => lib.setTags(e.id, ['x'.repeat(41)]), { message: 'Invalid tags' });
  assert.throws(() => lib.setTags(e.id, 'nope'), { message: 'Invalid tags' });
  assert.throws(() => lib.setTags(e.id, [1]), { message: 'Invalid tags' });
  // the limits themselves are fine
  assert.equal(lib.setTags(e.id, Array.from({ length: 20 }, (_, i) => 't' + i)).tags.length, 20);
  assert.equal(lib.setTags(e.id, ['x'.repeat(40)]).tags[0].length, 40);
}));

test('touch sets lastUsedAt', () => withDir((dir) => {
  const lib = make(dir);
  const e = lib.add(fields(1));
  lib.touch(e.id);
  const t = lib.get(e.id).lastUsedAt;
  assert.equal(typeof t, 'string');
  assert.equal(make(dir).get(e.id).lastUsedAt, t);
  assert.doesNotThrow(() => lib.touch('nope'));
}));

test('remove deletes the entry', () => withDir((dir) => {
  const lib = make(dir);
  const a = lib.add(fields(1));
  lib.add(fields(2));
  lib.remove(a.id);
  assert.equal(lib.get(a.id), null);
  assert.equal(lib.list().length, 1);
  assert.equal(make(dir).list().length, 1);
  assert.doesNotThrow(() => lib.remove('nope'));
}));

test('findByVideo returns matches newest first, including missing files', () => withDir((dir) => {
  const lib = make(dir, { exists: () => false });
  lib.add(fields(1, { path: 'D:\\a.mp4' }));
  lib.add(fields(1, { path: 'D:\\b.mp4' }));
  lib.add(fields(1, { path: 'D:\\c.mp4', height: 720 }));
  lib.add(fields(2, { path: 'D:\\d.mp4' }));
  assert.deepEqual(lib.findByVideo('v1', 1080).map((e) => e.path), ['D:\\b.mp4', 'D:\\a.mp4']);
  assert.deepEqual(lib.findByVideo('v1', 720).map((e) => e.path), ['D:\\c.mp4']);
  assert.deepEqual(lib.findByVideo('nope', 1080), []);
}));

function v1(i) {
  return {
    videoId: 'v' + i, url: 'https://youtu.be/v' + i, title: 'T' + i, channel: 'C', thumbnail: 't',
    height: 1080, path: 'D:\\x\\' + i + '.mp4', project: 'P', at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
  };
}

test('migrateHistory maps v1 entries once and is a no-op the second time', () => withDir((dir) => {
  const lib = make(dir);
  const history = [v1(3), v1(2), v1(1)]; // v1 history is newest first
  lib.migrateHistory(history);
  const list = lib.list();
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((e) => e.videoId), ['v3', 'v2', 'v1']);
  assert.deepEqual(list[0].tags, []);
  assert.equal(list[0].addedAt, history[0].at);
  assert.equal(list[0].project, 'P');
  assert.equal(list[0].path, 'D:\\x\\3.mp4');
  lib.migrateHistory([v1(9)]);
  assert.equal(make(dir).list().length, 3);
  assert.equal(make(dir).findByVideo('v9', 1080).length, 0);
}));

test('migrateHistory with nothing to migrate still marks the library as migrated', () => withDir((dir) => {
  const lib = make(dir);
  lib.migrateHistory([]);
  assert.equal(fs.existsSync(path.join(dir, 'library.json')), true);
  lib.migrateHistory([v1(1)]);
  assert.equal(lib.list().length, 0);
}));

test('migrateHistory tolerates junk', () => withDir((dir) => {
  const lib = make(dir);
  lib.migrateHistory([null, 5, v1(1), { title: 'no path' }]);
  assert.equal(lib.list().length, 1);
}));

test('a corrupt library.json is backed up to .bak and an empty library is used', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'library.json'), '{not json');
  const lib = make(dir);
  assert.deepEqual(lib.list(), []);
  assert.equal(fs.readFileSync(path.join(dir, 'library.json.bak'), 'utf8'), '{not json');
  lib.add(fields(1));
  assert.equal(make(dir).list().length, 1);
}));

test('list({limit}) filters, sorts and slices before touching the disk', () => withDir((dir) => {
  let calls = 0;
  const lib = make(dir, { exists: () => { calls++; return true; } });
  for (let i = 1; i <= 10; i++) lib.add(fields(i));
  calls = 0;
  const top = lib.list({ limit: 2 });
  assert.deepEqual(top.map((e) => e.videoId), ['v10', 'v9']);
  assert.equal(calls, 2);
  calls = 0;
  assert.equal(lib.list({ query: 'title 1', limit: 1 }).length, 1);
  assert.equal(calls, 1);
}));

test('findByPath, has and entries never touch the disk', () => withDir((dir) => {
  let calls = 0;
  const lib = make(dir, { exists: () => { calls++; return true; } });
  const a = lib.add(fields(1));
  lib.add(fields(2));
  calls = 0;
  assert.equal(lib.findByPath('d:\\CLIPS\\1.mp4').id, a.id);
  assert.equal(lib.findByPath('D:\\nope.mp4'), null);
  assert.equal(lib.findByPath(42), null);
  assert.equal(lib.has('D:/clips/2.mp4'), true);
  assert.equal(lib.has('D:\\other.mp4'), false);
  const raw = lib.entries();
  assert.equal(raw.length, 2);
  assert.equal('missing' in raw[0], false);
  raw[0].title = 'changed'; // a clone
  assert.notEqual(lib.entries()[0].title, 'changed');
  assert.equal(calls, 0);
}));

test('add rejects a missing or non-string path', () => withDir((dir) => {
  const lib = make(dir);
  for (const bad of [undefined, null, '', 42, {}]) {
    assert.throws(() => lib.add(fields(1, { path: bad })), { message: 'Invalid library entry' });
  }
  assert.throws(() => lib.add(), { message: 'Invalid library entry' });
  assert.equal(lib.list().length, 0);
}));

test('paths that differ only by slash style or case are the same entry', () => withDir((dir) => {
  const lib = make(dir);
  const a = lib.add(fields(1, { path: 'D:/clips/a.mp4' }));
  const b = lib.add(fields(1, { path: 'D:\\Clips\\A.mp4', title: 'again' }));
  assert.equal(b.id, a.id);
  assert.equal(lib.list().length, 1);
  assert.equal(lib.has('d:\\CLIPS/a.MP4'), true);
}));

test('a read error other than ENOENT is rethrown, not treated as an empty library', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify({ version: 1, entries: [] }));
  const readFileSync = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
  assert.throws(() => make(dir, { readFileSync }), { message: 'Library could not be read: EACCES' });
  assert.equal(fs.existsSync(path.join(dir, 'library.json.bak')), false);
  // a missing file is still just an empty library
  const enoent = () => { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); };
  assert.deepEqual(make(dir, { readFileSync: enoent }).list(), []);
}));

test('dropping malformed entries on load keeps a .bak of the original file', () => withDir((dir) => {
  const good = { id: 'g', path: 'D:\\g.mp4', title: 'good', tags: [], addedAt: '2026-01-01T00:00:00.000Z' };
  const original = JSON.stringify({ version: 1, entries: [good, { id: 'bad' }, null, { id: 'x', path: 5 }] });
  fs.writeFileSync(path.join(dir, 'library.json'), original);
  const lib = make(dir);
  assert.deepEqual(lib.list().map((e) => e.id), ['g']);
  assert.equal(fs.readFileSync(path.join(dir, 'library.json.bak'), 'utf8'), original);
  // a clean file makes no .bak
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'es-lib-'));
  try {
    fs.writeFileSync(path.join(dir2, 'library.json'), JSON.stringify({ version: 1, entries: [good] }));
    make(dir2);
    assert.equal(fs.existsSync(path.join(dir2, 'library.json.bak')), false);
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }
}));

// ---- startup (Task 7): an unreadable library must not block the window

const denied = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };

test('openLibrary: a readable library is ok', () => withDir((dir) => {
  const { library, status } = openLibrary(dir);
  assert.deepEqual(status, { ok: true, error: null });
  library.add(fields(1));
  assert.ok(fs.existsSync(path.join(dir, 'library.json')));
}));

test('openLibrary: an unreadable library.json gives an empty in-memory library that never writes', () => withDir((dir) => {
  const file = path.join(dir, 'library.json');
  const original = JSON.stringify({ version: 1, entries: [{ id: 'k', path: 'D:/k.mp4', tags: [] }] });
  fs.writeFileSync(file, original);
  const { library, status } = openLibrary(dir, { readFileSync: denied });
  assert.deepEqual(status, { ok: false, error: 'Library could not be read: EACCES' });
  assert.deepEqual(library.list(), []);
  const e = library.add(fields(1));
  assert.equal(library.get(e.id).title, 'Title 1', 'it still works for this session');
  library.setTags(e.id, ['x']);
  library.touch(e.id);
  library.remove(e.id);
  library.migrateHistory([{ videoId: 'h', path: 'D:/h.mp4', at: '2026-01-01T00:00:00Z' }]);
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'the real file is never overwritten');
  assert.deepEqual(fs.readdirSync(dir), ['library.json']);
}));

test('migrateSettingsHistory: migrates once, then clears settings.history', () => withDir((dir) => {
  const updates = [];
  let state = { history: [{ videoId: 'h', url: 'u', title: 'T', height: 720, path: 'D:/h.mp4', at: '2026-01-01T00:00:00Z' }] };
  const settings = { get: () => state, update: (p) => { updates.push(p); state = { ...state, ...p }; return state; } };
  const { library, status } = openLibrary(dir);
  migrateSettingsHistory(library, status, settings);
  assert.deepEqual(library.list().map((e) => e.videoId), ['h']);
  assert.deepEqual(updates, [{ history: [] }]);
  migrateSettingsHistory(library, status, settings);
  assert.equal(updates.length, 1, 'an empty history is not written again');
}));

test('migrateSettingsHistory: a library migrated earlier still gets the old history cleared', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify({ version: 1, entries: [] }));
  const updates = [];
  const settings = { get: () => ({ history: [{ path: 'D:/x.mp4' }] }), update: (p) => { updates.push(p); } };
  const { library, status } = openLibrary(dir);
  migrateSettingsHistory(library, status, settings);
  assert.deepEqual(library.list(), [], 'never migrated twice');
  assert.deepEqual(updates, [{ history: [] }]);
}));

test('migrateSettingsHistory: an unavailable library keeps settings.history', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'library.json'), '{}');
  const updates = [];
  const settings = { get: () => ({ history: [{ path: 'D:/x.mp4' }] }), update: (p) => { updates.push(p); } };
  const { library, status } = openLibrary(dir, { readFileSync: denied });
  migrateSettingsHistory(library, status, settings);
  assert.deepEqual(updates, []);
  assert.deepEqual(library.list(), []);
}));

test('migrateSettingsHistory: a failed migration keeps settings.history and does not throw', () => withDir((dir) => {
  const updates = [];
  const settings = { get: () => ({ history: [{ path: 'D:/x.mp4' }] }), update: (p) => { updates.push(p); } };
  const library = { migrateHistory: () => { throw new Error('disk full'); } };
  const orig = console.error;
  console.error = () => {};
  try {
    migrateSettingsHistory(library, { ok: true, error: null }, settings);
  } finally {
    console.error = orig;
  }
  assert.deepEqual(updates, []);
}));

test('normalizeTags is exported for the settings validator', () => {
  assert.deepEqual(normalizeTags([' a ', 'A', 'b', '']), ['a', 'b']);
  assert.throws(() => normalizeTags('a'), { message: 'Invalid tags' });
});

// ---- fix round 1: a re-add (re-download) never wipes tags or the project

test('add on an existing path keeps its tags unless replaceTags is set', () => withDir((dir) => {
  const lib = make(dir);
  const a = lib.add(fields(1, { tags: ['first'] }));
  lib.setTags(a.id, ['rain', 'mood']);
  assert.deepEqual(lib.add(fields(1, { tags: ['broll'] })).tags, ['rain', 'mood']);
  assert.deepEqual(lib.add(fields(1, { tags: ['broll'] }), { replaceTags: true }).tags, ['broll']);
  // a new entry still takes the given tags
  assert.deepEqual(lib.add(fields(2, { tags: ['broll'] })).tags, ['broll']);
}));

test('add on an existing path never overwrites the project with null', () => withDir((dir) => {
  const lib = make(dir);
  lib.add(fields(1, { project: 'Client Edit' }));
  assert.equal(lib.add(fields(1, { project: null })).project, 'Client Edit');
  assert.equal(lib.add(fields(1, { project: undefined })).project, 'Client Edit');
  assert.equal(lib.add(fields(1, { project: 'Other' })).project, 'Other');
}));

test("frames is stored, and a merge with only {path, fps, frames} keeps everything else (Resolve's clip info)", () => withDir((dir) => {
  const lib = make(dir);
  const a = lib.add(fields(1));
  lib.setTags(a.id, ['keep']);
  assert.equal(a.frames, null);
  const b = lib.add({ path: a.path, fps: 23.976, frames: 1438 });
  assert.equal(b.id, a.id);
  assert.equal(b.fps, 23.976);
  assert.equal(b.frames, 1438);
  assert.equal(b.title, 'Title 1');
  assert.equal(b.project, 'P');
  assert.deepEqual(b.tags, ['keep']);
  assert.equal(make(dir).get(a.id).frames, 1438, 'persisted');
}));

// ---- suite schema (Open Shelf) ----

const shelf = (i, extra) => ({
  app: 'open-shelf', kind: 'sfx', source: 'pexels', sourceId: String(i), rendition: 'hd',
  title: 'Shelf ' + i, path: 'D:/shelf/' + i + '.wav', licence: null, ...extra,
});

test('an old entry without app reads back as a project B-roll of Clip Grabber', () => withDir((dir) => {
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify({
    version: 1, entries: [{ id: 'old', videoId: 'abc', height: 1080, path: 'D:/old.mp4', tags: [], addedAt: '2025-01-01T00:00:00.000Z' }],
  }));
  const e = make(dir).get('old');
  assert.equal(e.app, 'clip-grabber');
  assert.equal(e.kind, 'broll');
  assert.equal(e.location, 'project');
  assert.deepEqual(e.suiteTagHistory, []);
}));

test('a new entry without app is a Clip Grabber B-roll too; Open Shelf fields persist', () => withDir((dir) => {
  const lib = make(dir);
  assert.equal(lib.add(fields(1)).kind, 'broll');
  const e = lib.add(shelf(9, { location: 'global', licence: { code: 'cc0' }, hasAlpha: true, width: 640, creator: 'Ann', sourceUrl: 'https://x/y' }));
  const again = make(dir).get(e.id);
  assert.equal(again.app, 'open-shelf');
  assert.equal(again.location, 'global');
  assert.deepEqual(again.licence, { code: 'cc0' });
  assert.equal(again.hasAlpha, true);
  assert.equal(again.width, 640);
  assert.equal(again.creator, 'Ann');
}));

test('entryKey: videoId-height for Clip Grabber, source-sourceId-rendition otherwise', () => {
  assert.equal(entryKey({ app: 'clip-grabber', videoId: 'abc', height: 1080 }), 'abc-1080');
  assert.equal(entryKey({ videoId: 'abc', height: 1080 }), 'abc-1080');
  assert.equal(entryKey({ app: 'open-shelf', source: 'pexels', sourceId: '9', rendition: 'hd' }), 'pexels-9-hd');
});

test('list filters by kind and by badge (no licence is unknown)', () => withDir((dir) => {
  const lib = make(dir);
  lib.add(fields(1));
  lib.add(shelf(2, { kind: 'sfx' }));
  lib.add(shelf(3, { kind: 'music', licence: { code: 'cc0' } }));
  assert.deepEqual(lib.list({ kind: 'sfx' }).map((e) => e.sourceId), ['2']);
  assert.deepEqual(lib.list({ kind: 'broll' }).map((e) => e.videoId), ['v1']);
  assert.deepEqual(lib.list({ badge: 'unknown' }).map((e) => e.title), ['Shelf 2', 'Title 1']);
  assert.deepEqual(lib.list({ badge: 'free' }), []);
}));

test('findBySource matches source, id and rendition', () => withDir((dir) => {
  const lib = make(dir);
  lib.add(shelf(9));
  lib.add(shelf(9, { rendition: 'sd', path: 'D:/shelf/9sd.wav' }));
  lib.add(shelf(8));
  assert.deepEqual(lib.findBySource('pexels', '9', 'hd').map((e) => e.path), ['D:/shelf/9.wav']);
  assert.equal(lib.findBySource('pexels', '9', 'sd').length, 1);
  assert.deepEqual(lib.findBySource('pixabay', '9', 'hd'), []);
}));

test('migrateBrollTag adds B-roll once to B-roll entries and keeps their tags', () => withDir((dir) => {
  const lib = make(dir);
  const a = lib.add(fields(1, { tags: ['rain'] }));
  const b = lib.add(fields(2, { tags: ['b-roll', 'x'] }));
  const c = lib.add(shelf(3, { tags: ['song'] }));
  assert.equal(lib.migrateBrollTag(), 1);
  assert.deepEqual(lib.get(a.id).tags, ['rain', 'B-roll']);
  assert.deepEqual(lib.get(b.id).tags, ['b-roll', 'x']);
  assert.deepEqual(lib.get(c.id).tags, ['song']);
  assert.equal(lib.migrateBrollTag(), 0);
  assert.deepEqual(make(dir).get(a.id).tags, ['rain', 'B-roll']);
}));

test('noteSuiteTags de-duplicates, keeps the newest 100, and reports an unknown id', () => withDir((dir) => {
  const lib = make(dir);
  const e = lib.add(shelf(1));
  lib.noteSuiteTags(e.id, ['a', 'b']);
  assert.deepEqual(lib.noteSuiteTags(e.id, ['A', 'c']).suiteTagHistory, ['a', 'b', 'c']);
  assert.deepEqual(make(dir).get(e.id).suiteTagHistory, ['a', 'b', 'c']);
  const many = Array.from({ length: 100 }, (_, i) => 't' + i);
  assert.equal(lib.noteSuiteTags(e.id, many).suiteTagHistory.length, 100);
  assert.equal(lib.get(e.id).suiteTagHistory[99], 't99');
  assert.equal(lib.noteSuiteTags('nope', ['a']), null);
  assert.throws(() => lib.noteSuiteTags(e.id, 'x'), /Invalid tags/);
}));

// Counts library.json writes (save() writes library.json.tmp, then renames it).
function countSaves(t) {
  const real = fs.writeFileSync;
  let n = 0;
  t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
    if (String(file).endsWith('library.json.tmp')) n++;
    return real.call(fs, file, ...rest);
  });
  return () => n;
}

test('noteSuiteTags with nothing new writes nothing', (t) => withDir((dir) => {
  const lib = make(dir);
  const e = lib.add(shelf(1));
  lib.noteSuiteTags(e.id, ['a', 'b']);
  const saves = countSaves(t);
  assert.deepEqual(lib.noteSuiteTags(e.id, ['A', 'b']).suiteTagHistory, ['a', 'b']);
  assert.deepEqual(lib.noteSuiteTags(e.id, []).suiteTagHistory, ['a', 'b']);
  assert.equal(saves(), 0);
  lib.noteSuiteTags(e.id, ['c']);
  assert.equal(saves(), 1);
}));

test('noteSuiteTagsMany notes many entries with at most one write', (t) => withDir((dir) => {
  const lib = make(dir);
  const ids = Array.from({ length: 200 }, (_, i) => lib.add(shelf(i)).id);
  const saves = countSaves(t);
  assert.equal(lib.noteSuiteTagsMany(ids.map((id) => ({ id, tags: ['SFX', 'x'] }))), 200);
  assert.equal(saves(), 1);
  assert.deepEqual(make(dir).get(ids[199]).suiteTagHistory, ['SFX', 'x']);
  // Nothing new: no write at all. Unknown ids are skipped.
  assert.equal(lib.noteSuiteTagsMany([...ids.map((id) => ({ id, tags: ['sfx'] })), { id: 'nope', tags: ['a'] }]), 0);
  assert.equal(saves(), 1);
}));

test('migrateBrollTag never pushes an entry past 20 tags and writes nothing when nothing changed', (t) => withDir((dir) => {
  const lib = make(dir);
  const full = Array.from({ length: 20 }, (_, i) => 't' + i);
  const a = lib.add(fields(1, { tags: full }));
  const saves = countSaves(t);
  assert.equal(lib.migrateBrollTag(), 0);
  assert.deepEqual(lib.get(a.id).tags, full);
  assert.equal(saves(), 0);
}));

test('setMusic stores the key and tempo, survives a reload and a second add, and writes only changes', () => withDir((dir) => {
  const lib = make(dir);
  const music = { key: { name: 'A minor', camelot: '8A', confidence: 'high', alt: null }, bpm: 120 };
  const e = lib.add(fields(1, { kind: 'music' }));
  assert.equal(e.music, null);
  assert.equal(lib.setMusic(e.id, music), true);
  assert.equal(lib.setMusic(e.id, music), false);
  assert.equal(lib.setMusic('nope', music), false);
  lib.add(fields(1, { kind: 'music' }));
  assert.deepEqual(make(dir).get(e.id).music, music);
}));
