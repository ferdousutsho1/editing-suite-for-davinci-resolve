'use strict';

// The OAuth2 authorisation-code flow of Freesound:
// https://freesound.org/docs/api/authentication.html#oauth2-authentication
// Token answers in tests/fixtures/sources/freesound-token.json and freesound-refresh.json.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createFreesoundAuth } = require('../plugin/apps/open-shelf/freesound-auth');

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'sources', name), 'utf8'));
const TOKEN_URL = 'https://freesound.org/apiv2/oauth2/access_token/';
const NOW = 1_700_000_000_000;

// secrets backed by an object, like core/secrets.js (set with an empty value removes).
function fakeSecrets(initial = {}) {
  const data = JSON.parse(JSON.stringify(initial));
  return {
    data,
    get: (s, f) => (data[s] && data[s][f]) || null,
    has: (s, f) => !!(data[s] && data[s][f]),
    set(s, f, v) {
      data[s] = data[s] || {};
      if (v == null || v === '') delete data[s][f];
      else data[s][f] = v;
    },
  };
}
const KEYS = { freesound: { clientId: 'CID', clientSecret: 'SECRET' } };

function fakeHttp(...replies) {
  const http = {
    posts: [],
    async postForm(url, fields) {
      http.posts.push({ url, fields });
      const r = replies.length > 1 ? replies.shift() : replies[0];
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return http;
}

// A window the test drives: navigate(url) plays a navigation, shut() the user closing it.
function fakeWindow() {
  const win = {
    closed: 0, navigate: null, shut: null,
    onNavigate(cb) { win.navigate = cb; },
    onClosed(cb) { win.shut = cb; },
    close() { win.closed += 1; },
  };
  return win;
}
function makeAuth({ secrets = fakeSecrets(KEYS), http = fakeHttp(fixture('freesound-token.json')), win = fakeWindow(), now = () => NOW } = {}) {
  const opened = [];
  const auth = createFreesoundAuth({
    secrets, http, now, openWindow: (url) => { opened.push(url); return win; },
  });
  return { auth, secrets, http, win, opened };
}

test('login opens the Freesound authorise page, and resolves once the window navigates to ?code=', async () => {
  const { auth, win, opened, secrets, http } = makeAuth();
  const done = auth.login();
  assert.deepEqual(opened, ['https://freesound.org/apiv2/oauth2/authorize/?client_id=CID&response_type=code']);
  // Navigations without a code are ignored.
  win.navigate('https://freesound.org/apiv2/oauth2/authorize/?client_id=CID&response_type=code');
  win.navigate('https://freesound.org/home/login/?next=/apiv2/oauth2/authorize/');
  assert.equal(http.posts.length, 0);
  win.navigate('https://freesound.org/home/app_permissions/permission_granted/?code=abc');
  await done;
  assert.equal(http.posts.length, 1);
  assert.equal(http.posts[0].url, TOKEN_URL);
  assert.deepEqual(http.posts[0].fields, {
    client_id: 'CID', client_secret: 'SECRET', grant_type: 'authorization_code', code: 'abc',
  });
  assert.equal(win.closed, 1);
  assert.deepEqual(secrets.data.freesound, {
    clientId: 'CID', clientSecret: 'SECRET',
    accessToken: 'ACCESS-1', refreshToken: 'REFRESH-1', expiresAt: String(NOW + 86400 * 1000),
  });
  assert.equal(auth.loggedIn(), true);
  assert.equal(await auth.accessToken(), 'ACCESS-1');
});

test('login ignores a code on any host but freesound.org, and a repeat of the redirect', async () => {
  const { auth, win, http } = makeAuth();
  const done = auth.login();
  win.navigate('https://evil.example/?code=stolen');
  win.navigate('https://freesound.org.evil.example/?code=stolen');
  win.navigate('http://freesound.org/home/app_permissions/permission_granted/?code=plain');
  win.navigate('https://freesound.org/home/app_permissions/permission_granted/?code=');
  assert.equal(http.posts.length, 0);
  win.navigate('https://www.freesound.org/home/app_permissions/permission_granted/?code=real');
  win.navigate('https://freesound.org/home/app_permissions/permission_granted/?code=again');
  await done;
  assert.equal(http.posts.length, 1);
  assert.equal(http.posts[0].fields.code, 'real');
});

test('login rejects LOGIN_CANCELLED when the window closes without a code, or the user denies access', async () => {
  const a = makeAuth();
  const closed = a.auth.login();
  a.win.shut();
  await assert.rejects(closed, { code: 'LOGIN_CANCELLED' });
  assert.equal(a.http.posts.length, 0);

  const b = makeAuth();
  const denied = b.auth.login();
  b.win.navigate('https://freesound.org/home/app_permissions/permission_granted/?error=access_denied');
  await assert.rejects(denied, { code: 'LOGIN_CANCELLED' });
  assert.equal(b.win.closed, 1);
  assert.equal(b.auth.loggedIn(), false);
});

test('closing the window after the code arrived does not cancel the login', async () => {
  const { auth, win } = makeAuth();
  const done = auth.login();
  win.navigate('https://freesound.org/x/?code=abc');
  win.shut();
  await done;
  assert.equal(await auth.accessToken(), 'ACCESS-1');
});

test('login needs the client id, and a refused code rejects without storing anything', async () => {
  const none = makeAuth({ secrets: fakeSecrets() });
  await assert.rejects(none.auth.login(), { code: 'NO_KEY' });
  assert.deepEqual(none.opened, []);

  const refused = makeAuth({ http: fakeHttp(Object.assign(new Error('HTTP 400'), { code: 'HTTP_400', status: 400 })) });
  const done = refused.auth.login();
  refused.win.navigate('https://freesound.org/x/?code=bad');
  await assert.rejects(done, { code: 'HTTP_400' });
  assert.equal(refused.win.closed, 1);
  assert.equal(refused.auth.loggedIn(), false);

  const empty = makeAuth({ http: fakeHttp({ error: 'invalid_grant' }) });
  const d2 = empty.auth.login();
  empty.win.navigate('https://freesound.org/x/?code=bad');
  await assert.rejects(d2, { code: 'KEY_REJECTED' });
  assert.equal(empty.secrets.has('freesound', 'accessToken'), false);
});

test('a login already under way is shared, not opened twice', async () => {
  const { auth, win, opened } = makeAuth();
  const a = auth.login();
  const b = auth.login();
  win.navigate('https://freesound.org/x/?code=abc');
  await Promise.all([a, b]);
  assert.equal(opened.length, 1);
});

test('accessToken is null when logged out, and the stored token while it has more than 60 s left', async () => {
  const none = makeAuth();
  assert.equal(await none.auth.accessToken(), null);
  assert.equal(none.auth.loggedIn(), false);

  const secrets = fakeSecrets({
    freesound: { ...KEYS.freesound, accessToken: 'ACCESS-0', refreshToken: 'REFRESH-0', expiresAt: String(NOW + 61_000) },
  });
  const { auth, http } = makeAuth({ secrets });
  assert.equal(await auth.accessToken(), 'ACCESS-0');
  assert.equal(http.posts.length, 0);
});

test('accessToken refreshes when the token expires in 30 s, with grant_type=refresh_token', async () => {
  const secrets = fakeSecrets({
    freesound: { ...KEYS.freesound, accessToken: 'ACCESS-0', refreshToken: 'REFRESH-0', expiresAt: String(NOW + 30_000) },
  });
  const http = fakeHttp(fixture('freesound-refresh.json'));
  const { auth } = makeAuth({ secrets, http });
  assert.equal(await auth.accessToken(), 'ACCESS-2');
  assert.equal(http.posts.length, 1);
  assert.equal(http.posts[0].url, TOKEN_URL);
  assert.deepEqual(http.posts[0].fields, {
    client_id: 'CID', client_secret: 'SECRET', grant_type: 'refresh_token', refresh_token: 'REFRESH-0',
  });
  assert.equal(secrets.get('freesound', 'accessToken'), 'ACCESS-2');
  assert.equal(secrets.get('freesound', 'refreshToken'), 'REFRESH-2');
  assert.equal(secrets.get('freesound', 'expiresAt'), String(NOW + 86400 * 1000));
  // Now fresh: no second refresh.
  assert.equal(await auth.accessToken(), 'ACCESS-2');
  assert.equal(http.posts.length, 1);
});

test('concurrent calls share one refresh, and an unreadable expiry counts as expired', async () => {
  const secrets = fakeSecrets({
    freesound: { ...KEYS.freesound, accessToken: 'ACCESS-0', refreshToken: 'REFRESH-0', expiresAt: 'soon' },
  });
  const http = fakeHttp(fixture('freesound-refresh.json'));
  const { auth } = makeAuth({ secrets, http });
  const [a, b] = await Promise.all([auth.accessToken(), auth.accessToken()]);
  assert.equal(a, 'ACCESS-2');
  assert.equal(b, 'ACCESS-2');
  assert.equal(http.posts.length, 1);
});

test('a refused refresh logs the user out; a network failure keeps the login and reports the error', async () => {
  const stale = () => fakeSecrets({
    freesound: { ...KEYS.freesound, accessToken: 'ACCESS-0', refreshToken: 'REFRESH-0', expiresAt: String(NOW - 1000) },
  });
  const rejected = stale();
  const a = makeAuth({
    secrets: rejected, http: fakeHttp(Object.assign(new Error('HTTP 400'), { code: 'HTTP_400', status: 400 })),
  });
  assert.equal(await a.auth.accessToken(), null);
  assert.equal(a.auth.loggedIn(), false);
  assert.deepEqual(Object.keys(rejected.data.freesound).sort(), ['clientId', 'clientSecret']);

  const offline = stale();
  const b = makeAuth({ secrets: offline, http: fakeHttp(Object.assign(new Error('Network error'), { code: 'NETWORK' })) });
  await assert.rejects(b.auth.accessToken(), { code: 'NETWORK' });
  assert.equal(b.auth.loggedIn(), true);

  const noRefresh = fakeSecrets({
    freesound: { ...KEYS.freesound, accessToken: 'ACCESS-0', expiresAt: String(NOW - 1000) },
  });
  const c = makeAuth({ secrets: noRefresh });
  assert.equal(await c.auth.accessToken(), null);
  assert.equal(c.http.posts.length, 0);
  assert.equal(c.auth.loggedIn(), false);
});

test('logout removes the three token fields and keeps the keys', async () => {
  const secrets = fakeSecrets({
    freesound: { ...KEYS.freesound, accessToken: 'A', refreshToken: 'R', expiresAt: String(NOW + 1e6) },
  });
  const { auth } = makeAuth({ secrets });
  assert.equal(auth.loggedIn(), true);
  await auth.logout();
  assert.equal(auth.loggedIn(), false);
  assert.deepEqual(secrets.data.freesound, KEYS.freesound);
  assert.equal(await auth.accessToken(), null);
});
