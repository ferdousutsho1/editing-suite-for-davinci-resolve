'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createProjectMusic } = require('../plugin/apps/project-music/service');
const { registerProjectMusicIpc } = require('../plugin/apps/project-music/ipc');
const { VERSION } = require('../plugin/core/music-key');
const F = require('../plugin/ui/apps/clip-grabber/format');

const MUSIC = { v: VERSION, key: { name: 'A minor', camelot: '8A', confidence: 'high', alt: { name: 'C major', camelot: '8B' } }, bpm: 120 };

function setup(t, { hear = async () => MUSIC, names = ['a.mp3', 'b.mp3'], ffmpeg = 'ffmpeg' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-pm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const clips = names.map((n) => {
    fs.writeFileSync(path.join(dir, n), n);
    return { filePath: path.join(dir, n), name: n, bin: 'Music', durationSec: 100 };
  });
  const state = { project: { projectName: 'P', clips }, heard: [] };
  const make = () => createProjectMusic({
    bridge: { listAudio: async () => state.project },
    getFfmpeg: async () => ffmpeg, cacheFile: path.join(dir, 'data', 'project-music.json'), tempDir: path.join(dir, 'tmp'),
    hear: async (file, pcm, deps) => { state.heard.push(path.basename(file)); return hear(file, pcm, deps); },
  });
  return { dir, state, make, clips };
}

// Resolves once every item is settled.
const settled = (s, n) => new Promise((resolve) => {
  const seen = [];
  s.on('changed', (i) => { if (!['queued', 'running'].includes(i.status)) { seen.push(i); if (seen.length === n) resolve(seen); } });
});

test('lists, detects and remembers across sessions, until the file changes; no path reaches the window', async (t) => {
  const { state, make, clips } = setup(t);
  state.project.clips.push({ ...clips[0], bin: 'Other' }); // the same file in another bin
  const s = make();
  const first = await s.list();
  assert.deepEqual(first.items.map((i) => [i.name, i.status]), [['a.mp3', 'none'], ['b.mp3', 'none']]);
  assert.equal(JSON.stringify(first).includes('es-pm-'), false);
  const all = settled(s, 2);
  assert.equal(s.detect([...first.items.map((i) => i.id), 'unknown']), 2);
  assert.ok((await all).every((i) => i.status === 'ready' && i.music.bpm === 120));

  const again = make();
  assert.deepEqual((await again.list()).items.map((i) => i.status), ['ready', 'ready']);
  fs.writeFileSync(clips[0].filePath, 'a different song');
  assert.deepEqual((await again.list()).items.map((i) => i.status), ['none', 'ready']);
  assert.deepEqual(state.heard, ['a.mp3', 'b.mp3']);
});

test('results from an older detector are shown and worked out again on their own', async (t) => {
  let result = { key: null, bpm: 90 };
  const { state, make } = setup(t, { names: ['a.mp3'], hear: async () => result });
  const s = make();
  const old = settled(s, 1);
  s.detect((await s.list()).items.map((i) => i.id));
  await old;
  result = MUSIC;
  const again = make();
  const fresh = settled(again, 1);
  const { items } = await again.list();
  assert.equal(items[0].music.bpm, 90);
  assert.deepEqual((await fresh)[0].music, MUSIC);
  assert.equal((await again.list()).items[0].status, 'ready');
  assert.equal(state.heard.length, 2);
});

test('a missing file is listed as missing and never queued', async (t) => {
  const { make, clips } = setup(t);
  fs.unlinkSync(clips[0].filePath);
  const s = make();
  const { items } = await s.list();
  assert.equal(items[0].status, 'missing');
  assert.equal(s.detect([items[0].id]), 0);
});

test('one unreadable file fails on its own and can be tried again', async (t) => {
  let bad = true;
  const { make } = setup(t, { hear: async (f) => { if (bad && f.endsWith('a.mp3')) throw new Error('nope'); return MUSIC; } });
  const s = make();
  const { items } = await s.list();
  const all = settled(s, 2);
  s.detect(items.map((i) => i.id));
  assert.deepEqual((await all).map((i) => i.status), ['failed', 'ready']);
  bad = false;
  const retry = settled(s, 1);
  s.detect([items[0].id]);
  assert.equal((await retry)[0].status, 'ready');
});

test('without ffmpeg the item says so', async (t) => {
  const s = setup(t, { ffmpeg: null, names: ['a.mp3'] }).make();
  const { items } = await s.list();
  const all = settled(s, 1);
  s.detect([items[0].id]);
  assert.match((await all)[0].error, /ffmpeg was not found/);
});

test('stop, and opening another project, end the running file and drop the rest', async (t) => {
  const waitForAbort = (_f, _p, { signal }) => new Promise((_r, reject) => { signal.addEventListener('abort', () => reject(new Error('CANCELLED'))); });
  const { state, make } = setup(t, { hear: waitForAbort });
  const s = make();
  const ids = (await s.list()).items.map((i) => i.id);
  s.detect(ids);
  await new Promise((r) => { setTimeout(r, 10); });
  await s.stop();
  assert.deepEqual((await s.list()).items.map((i) => i.status), ['none', 'none']);
  s.detect(ids);
  await new Promise((r) => { setTimeout(r, 10); });
  state.project = { projectName: 'Other', clips: [] };
  const all = settled(s, 2);
  await s.list();
  assert.deepEqual((await all).map((i) => i.status), ['none', 'none']);
  assert.equal(state.heard.length, 2);
  state.project = null;
  assert.deepEqual(await s.list(), { project: null, items: [] });
});

test('IPC accepts only ids of the right shape, from the suite page', async () => {
  const h = {};
  const got = [];
  const url = 'file:///C:/ui/index.html';
  registerProjectMusicIpc({ handle: (c, f) => { h[c] = f; } }, {
    service: { list: () => 'L', detect: (ids) => { got.push(ids); return ids.length; }, stop() {}, on() {} }, getWindow: () => null, allowedSenderUrl: url,
  });
  const preload = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'preload.js'), 'utf8');
  assert.deepEqual([...preload.matchAll(/invoke\('(projectMusic:[^']+)'\)/g)].map((m) => m[1]).sort(), Object.keys(h).sort());
  assert.match(preload, /subscribe\('projectMusic:changed'\)/);
  const ev = { senderFrame: { url } };
  assert.equal(h['projectMusic:detect'](ev, ['a'.repeat(40)]), 1);
  for (const bad of [null, 'x', ['C:/a.mp3'], [1]]) assert.throws(() => h['projectMusic:detect'](ev, bad), /Invalid ids/);
  assert.throws(() => h['projectMusic:list']({ senderFrame: { url: 'https://evil.example/' } }));
  assert.equal(got.length, 1);
});

test('musicToFind takes what is long enough to be music and not done; the search matches name, bin and key', () => {
  const items = [
    { name: 'Theme', bin: 'Music', durationSec: 90, status: 'ready', music: MUSIC }, { name: 'Bed', bin: 'Music', durationSec: 90, status: 'none' },
    { name: 'Whoosh', bin: 'SFX', durationSec: 2, status: 'none' }, { name: 'Odd', bin: '', durationSec: null, status: 'none' },
  ];
  const names = (l) => l.map((i) => i.name);
  assert.deepEqual(names(F.musicToFind(items)), ['Bed', 'Odd']);
  assert.deepEqual(names(F.filterProjectMusic(items, 'a minor')), ['Theme']);
  assert.deepEqual(names(F.filterProjectMusic(items, '8a')), ['Theme']);
  assert.deepEqual(names(F.filterProjectMusic(items, 'SFX')), ['Whoosh']);
  assert.equal(F.filterProjectMusic(items, '').length, 4);
});
