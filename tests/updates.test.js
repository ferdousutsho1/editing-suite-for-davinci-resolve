'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createUpdates, pickAsset, allowedHost } = require('../plugin/core/updates');
const { RELEASES_PAGE } = require('../plugin/core/release-info');

const NOW = 1_800_000_000_000;
const H = 3600e3;
const COUPLE = 'https://github.com/o/r/releases/download';

function release(tag = 'v1.2.0', over = {}) {
  const v = tag.replace(/^v/, '');
  return {
    tag_name: tag, body: 'notes', html_url: 'https://github.com/o/r/releases/tag/' + tag, published_at: '2026-12-01T00:00:00Z',
    assets: [
      { name: `EditingSuite-Setup-${v}.exe`, browser_download_url: `${COUPLE}/${tag}/EditingSuite-Setup-${v}.exe`, size: 123 },
      { name: `EditingSuite-Setup-${v}.exe.sha256`, browser_download_url: `${COUPLE}/${tag}/EditingSuite-Setup-${v}.exe.sha256`, size: 90 },
    ],
    ...over,
  };
}

function setup({ rel = release(), err, cfg = {}, isDev = false, current = '1.0.0' } = {}) {
  const state = { updateCheckOnStartup: true, updateSkippedVersion: '', updateLastCheckedAt: 0, ...cfg };
  const calls = [];
  const updates = [];
  const fetchJson = async (url) => { calls.push(url); if (err) throw err; return rel; };
  const settings = { get: () => state, update: (p) => { updates.push(p); Object.assign(state, p); } };
  const u = createUpdates({ fetchJson, settings, currentVersion: current, isDev, now: () => NOW });
  return { u, calls, updates, state };
}

test('newer release is available with its asset and sha256', async () => {
  const { u } = setup();
  const r = await u.check({ manual: true });
  assert.equal(r.status, 'available');
  assert.equal(r.latest, '1.2.0');
  assert.equal(r.current, '1.0.0');
  assert.equal(r.asset.size, 123);
  assert.equal(r.asset.name, 'EditingSuite-Setup-1.2.0.exe');
  assert.match(r.sha256Url, /\.exe\.sha256$/);
  assert.equal(r.skipped, false);
  assert.equal(u.last(), r);
});

test('same or older is up-to-date', async () => {
  for (const tag of ['v1.0.0', 'v0.9.0']) {
    const r = await setup({ rel: release(tag) }).u.check({ manual: true });
    assert.equal(r.status, 'up-to-date');
    assert.equal(r.current, '1.0.0');
  }
});

test('missing asset', async () => {
  const rel = release('v1.2.0', { assets: [{ name: 'x.zip', browser_download_url: COUPLE + '/x.zip', size: 1 }] });
  const r = await setup({ rel }).u.check({ manual: true });
  assert.deepEqual(r, { status: 'error', message: "This update couldn't be verified." });
});

test('asset on another host is refused', async () => {
  const rel = release();
  rel.assets[0].browser_download_url = 'https://evil.example/x.exe';
  const r = await setup({ rel }).u.check({ manual: true });
  assert.equal(r.status, 'error');
  assert.equal(r.message, "This update couldn't be verified.");
});

test('startup check runs once per 24h', async () => {
  let s = setup({ cfg: { updateLastCheckedAt: NOW - 1 * H } });
  assert.deepEqual(await s.u.check({ manual: false }), { status: 'skipped-check' });
  assert.equal(s.calls.length, 0);
  s = setup({ cfg: { updateLastCheckedAt: NOW - 25 * H } });
  const r = await s.u.check({ manual: false });
  assert.equal(r.status, 'available');
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.updates, [{ updateLastCheckedAt: NOW }]);
});

test('startup check off', async () => {
  const s = setup({ cfg: { updateCheckOnStartup: false } });
  assert.deepEqual(await s.u.check({ manual: false }), { status: 'skipped-check' });
  assert.equal(s.calls.length, 0);
  assert.equal((await s.u.check({ manual: true })).status, 'available');
});

test('skipped version is flagged', async () => {
  const r = await setup({ cfg: { updateSkippedVersion: '1.2.0' } }).u.check({ manual: true });
  assert.equal(r.status, 'available');
  assert.equal(r.skipped, true);
});

test('maps 403/404/network errors to messages', async () => {
  const cases = [
    ['NOT_FOUND', 'No releases have been published yet.'],
    ['RATE_LIMITED', 'GitHub is busy. Try again in a few minutes.'],
    ['KEY_REJECTED', 'GitHub is busy. Try again in a few minutes.'],
    [undefined, "Couldn't reach GitHub. Check your internet connection."],
    ['HTTP_500', "Couldn't reach GitHub. Check your internet connection."],
  ];
  for (const [code, message] of cases) {
    const err = Object.assign(new Error('x'), code ? { code } : {});
    const s = setup({ err });
    assert.deepEqual(await s.u.check({ manual: true }), { status: 'error', message });
    assert.deepEqual(s.updates, [{ updateLastCheckedAt: NOW }]);
  }
});

test('startup check failure is silent', async () => {
  const s = setup({ err: new Error('offline') });
  const r = await s.u.check({ manual: false });
  assert.equal(r.status, 'error');
  assert.equal(s.updates.length, 1);
});

test('unparseable release tag is an error result, not a throw', async () => {
  const r = await setup({ rel: release('v2.0.0-beta') }).u.check({ manual: true });
  assert.equal(r.status, 'error');
});

test('dev install never fetches', async () => {
  const s = setup({ isDev: true });
  assert.deepEqual(await s.u.check({ manual: true }), { status: 'dev', current: '1.0.0' });
  assert.deepEqual(await s.u.check({ manual: false }), { status: 'dev', current: '1.0.0' });
  assert.equal(s.calls.length, 0);
});

test('notes are clipped and pageUrl is github only', async () => {
  const rel = release('v1.2.0', { body: 'a'.repeat(30000), html_url: 'javascript:x' });
  const r = await setup({ rel }).u.check({ manual: true });
  assert.equal(r.notes.length, 20000);
  assert.equal(r.pageUrl, RELEASES_PAGE);
  const ok = await setup().u.check({ manual: true });
  assert.match(ok.pageUrl, /^https:\/\/github\.com\//);
  const nb = await setup({ rel: release('v1.2.0', { body: null }) }).u.check({ manual: true });
  assert.equal(nb.notes, '');
});

test('allowedHost and pickAsset', () => {
  assert.equal(allowedHost('https://github.com/a'), true);
  assert.equal(allowedHost('https://api.github.com/a'), true);
  assert.equal(allowedHost('https://objects.githubusercontent.com/a'), true);
  assert.equal(allowedHost('http://github.com/a'), false);
  assert.equal(allowedHost('https://evilgithub.com/a'), false);
  assert.equal(allowedHost('https://github.com.evil.example/a'), false);
  assert.equal(allowedHost('nonsense'), false);
  assert.equal(pickAsset({ assets: [] }, '1.2.0'), null);
  assert.equal(pickAsset(release(), '1.2.0').asset.name, 'EditingSuite-Setup-1.2.0.exe');
});

test('sha256 asset on a disallowed host is refused', async () => {
  const rel = release();
  rel.assets[1].browser_download_url = 'https://evil.example/x.sha256';
  const r = await setup({ rel }).u.check({ manual: true });
  assert.deepEqual(r, { status: 'error', message: "This update couldn't be verified." });
});

test('exe without a sha256 is refused', async () => {
  const rel = release();
  rel.assets = rel.assets.slice(0, 1);
  const r = await setup({ rel }).u.check({ manual: true });
  assert.deepEqual(r, { status: 'error', message: "This update couldn't be verified." });
});

test('a settings write failure does not make check() throw', async () => {
  const fetchJson = async () => release();
  const settings = { get: () => ({ updateCheckOnStartup: true, updateSkippedVersion: '', updateLastCheckedAt: 0 }), update: () => { throw new Error('disk full'); } };
  const u = createUpdates({ fetchJson, settings, currentVersion: '1.0.0', isDev: false, now: () => NOW });
  const orig = console.warn;
  console.warn = () => {};
  try {
    assert.equal((await u.check({ manual: true })).status, 'available');
  } finally {
    console.warn = orig;
  }
});

test('a last-checked time in the future counts as due', async () => {
  const s = setup({ cfg: { updateLastCheckedAt: NOW + 5 * H } });
  assert.equal((await s.u.check({ manual: false })).status, 'available');
  assert.equal(s.calls.length, 1);
});

test('allowedHost rejects explicit ports and userinfo', () => {
  assert.equal(allowedHost('https://github.com:8443/a'), false);
  assert.equal(allowedHost('https://user@github.com/a'), false);
  assert.equal(allowedHost('https://user:pw@github.com/a'), false);
  assert.equal(allowedHost('https://github.com:443/a'), true);
});
