'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createUpdates, allowedHost } = require('../plugin/core/updates');
const { LATEST_MANIFEST_URL } = require('../plugin/core/release-info');

const NOW = 1_800_000_000_000;
const H = 3600e3;
const BASE = 'https://github.com/ferdousutsho1/editing-suite-for-davinci-resolve/releases';
const UNVERIFIED = { status: 'error', message: "This update couldn't be verified." };

function manifest(version = '1.2.0', over = {}) {
  return { version, notes: 'notes', publishedAt: '2026-12-01T00:00:00Z', size: 123, ...over };
}

function setup({ rel = manifest(), err, cfg = {}, isDev = false, current = '1.0.0' } = {}) {
  const state = { updateCheckOnStartup: true, updateSkippedVersion: '', updateLastCheckedAt: 0, ...cfg };
  const calls = [];
  const updates = [];
  const fetchJson = async (url) => { calls.push(url); if (err) throw err; return rel; };
  const settings = { get: () => state, update: (p) => { updates.push(p); Object.assign(state, p); } };
  const u = createUpdates({ fetchJson, settings, currentVersion: current, isDev, now: () => NOW });
  return { u, calls, updates, state };
}

test('newer release is available with its asset, sha256 and page built from the version', async () => {
  const { u, calls } = setup();
  const r = await u.check({ manual: true });
  assert.deepEqual(calls, [LATEST_MANIFEST_URL]);
  assert.deepEqual(r, {
    status: 'available',
    current: '1.0.0',
    latest: '1.2.0',
    notes: 'notes',
    publishedAt: '2026-12-01T00:00:00Z',
    pageUrl: `${BASE}/tag/v1.2.0`,
    asset: { name: 'EditingSuite-Setup-1.2.0.exe', url: `${BASE}/download/v1.2.0/EditingSuite-Setup-1.2.0.exe`, size: 123 },
    sha256Url: `${BASE}/download/v1.2.0/EditingSuite-Setup-1.2.0.exe.sha256`,
    skipped: false,
  });
  assert.equal(u.last(), r);
});

test('a leading v on the manifest version is accepted and dropped', async () => {
  const r = await setup({ rel: manifest('v1.2.0') }).u.check({ manual: true });
  assert.equal(r.status, 'available');
  assert.equal(r.latest, '1.2.0');
  assert.equal(r.asset.name, 'EditingSuite-Setup-1.2.0.exe');
  assert.equal(r.pageUrl, `${BASE}/tag/v1.2.0`);
});

test('same or older is up-to-date', async () => {
  for (const v of ['1.0.0', '0.9.0', 'v1.0.0']) {
    const r = await setup({ rel: manifest(v) }).u.check({ manual: true });
    assert.deepEqual(r, { status: 'up-to-date', current: '1.0.0', latest: v.replace(/^v/, '') });
  }
});

test('an invalid version in the manifest is unverified', async () => {
  for (const version of ['2.0.0-beta', '1.2', '', null, 120, undefined, { a: 1 }]) {
    const r = await setup({ rel: manifest('1.2.0', { version }) }).u.check({ manual: true });
    assert.deepEqual(r, UNVERIFIED, String(version));
  }
});

test('an invalid size in the manifest is unverified', async () => {
  for (const size of [0, -5, 1.5, '123', null, undefined, NaN, Infinity, Number.MAX_SAFE_INTEGER + 2]) {
    const r = await setup({ rel: manifest('1.2.0', { size }) }).u.check({ manual: true });
    assert.deepEqual(r, UNVERIFIED, String(size));
    const older = await setup({ rel: manifest('0.9.0', { size }) }).u.check({ manual: true });
    assert.deepEqual(older, UNVERIFIED, 'older ' + String(size));
  }
});

test('a manifest that is not an object is unverified', async () => {
  for (const rel of [null, 'latest', 42, []]) {
    assert.deepEqual(await setup({ rel }).u.check({ manual: true }), UNVERIFIED, String(rel));
  }
});

test('notes are clipped, and non-string notes or publishedAt become empty', async () => {
  const r = await setup({ rel: manifest('1.2.0', { notes: 'a'.repeat(30000) }) }).u.check({ manual: true });
  assert.equal(r.notes.length, 20000);
  const odd = await setup({ rel: manifest('1.2.0', { notes: { x: 1 }, publishedAt: 17 }) }).u.check({ manual: true });
  assert.equal(odd.status, 'available');
  assert.equal(odd.notes, '');
  assert.equal(odd.publishedAt, '');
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
    ['BAD_JSON', "Couldn't reach GitHub. Check your internet connection."],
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

test('dev install never fetches', async () => {
  const s = setup({ isDev: true });
  assert.deepEqual(await s.u.check({ manual: true }), { status: 'dev', current: '1.0.0' });
  assert.deepEqual(await s.u.check({ manual: false }), { status: 'dev', current: '1.0.0' });
  assert.equal(s.calls.length, 0);
});

test('allowedHost', () => {
  assert.equal(allowedHost('https://github.com/a'), true);
  assert.equal(allowedHost('https://api.github.com/a'), true);
  assert.equal(allowedHost('https://objects.githubusercontent.com/a'), true);
  assert.equal(allowedHost('http://github.com/a'), false);
  assert.equal(allowedHost('https://evilgithub.com/a'), false);
  assert.equal(allowedHost('https://github.com.evil.example/a'), false);
  assert.equal(allowedHost('nonsense'), false);
});

test('pickAsset is gone', () => {
  assert.equal(require('../plugin/core/updates').pickAsset, undefined);
});

test('a settings write failure does not make check() throw', async () => {
  const fetchJson = async () => manifest();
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
