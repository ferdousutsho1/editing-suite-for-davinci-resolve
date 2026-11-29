'use strict';

// Freesound's OAuth2 authorisation-code flow: https://freesound.org/docs/api/authentication.html
// Searching needs only the client secret (as a token); downloading an original file needs
// a logged-in user. Tokens are kept through core/secrets.js under source 'freesound':
// accessToken, refreshToken and expiresAt (epoch milliseconds, as a string).
//
// `openWindow(url)` is injected and returns {onNavigate(cb), onClosed(cb)?, close()}. cb gets
// each URL the window navigates or redirects to. The real window is a sandboxed
// BrowserWindow with no preload, created by the main process.

const SOURCE = 'freesound';
const AUTHORIZE_URL = 'https://freesound.org/apiv2/oauth2/authorize/';
const TOKEN_URL = 'https://freesound.org/apiv2/oauth2/access_token/';
const REFRESH_MARGIN_MS = 60 * 1000;
const FIELDS = ['accessToken', 'refreshToken', 'expiresAt'];
const REDIRECT_HOSTS = ['freesound.org', 'www.freesound.org'];

function coded(code, message) {
  return Object.assign(new Error(message), { code });
}

// The authorisation code in a redirect, '' when the URL is not a Freesound redirect carrying one.
function codeIn(url) {
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    return { code: '', denied: false };
  }
  if (u.protocol !== 'https:' || !REDIRECT_HOSTS.includes(u.hostname.toLowerCase())) return { code: '', denied: false };
  return { code: u.searchParams.get('code') || '', denied: !!u.searchParams.get('error') };
}

function createFreesoundAuth({ secrets, http, openWindow, now = Date.now } = {}) {
  let loginInFlight = null;
  let refreshInFlight = null;

  // core/secrets.js is synchronous, which lets login() open its window before it first waits.
  function keys() {
    return { clientId: secrets.get(SOURCE, 'clientId'), clientSecret: secrets.get(SOURCE, 'clientSecret') };
  }

  async function store(reply) {
    if (!reply || typeof reply.access_token !== 'string' || !reply.access_token) {
      throw coded('KEY_REJECTED', 'Freesound did not give a token');
    }
    const lifetime = Number(reply.expires_in);
    const expiresAt = now() + (Number.isFinite(lifetime) && lifetime > 0 ? lifetime : 0) * 1000;
    await secrets.set(SOURCE, 'accessToken', reply.access_token);
    if (typeof reply.refresh_token === 'string' && reply.refresh_token) {
      await secrets.set(SOURCE, 'refreshToken', reply.refresh_token);
    }
    await secrets.set(SOURCE, 'expiresAt', String(expiresAt));
  }

  async function clear() {
    for (const field of FIELDS) await secrets.set(SOURCE, field, '');
  }

  async function exchange(code) {
    const { clientId, clientSecret } = keys();
    const reply = await http.postForm(TOKEN_URL, {
      client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code,
    });
    await store(reply);
  }

  async function runLogin() {
    const { clientId, clientSecret } = keys();
    if (!clientId || !clientSecret) throw coded('NO_KEY', 'No Freesound key');
    const win = openWindow(`${AUTHORIZE_URL}?client_id=${encodeURIComponent(clientId)}&response_type=code`);
    let settled = false;
    let finish = () => {};
    const outcome = new Promise((resolve, reject) => {
      finish = (err, code) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(code);
      };
    });
    win.onNavigate((url) => {
      if (settled) return;
      const { code, denied } = codeIn(url);
      if (code) finish(null, code);
      else if (denied) finish(coded('LOGIN_CANCELLED', 'Login cancelled'));
    });
    if (typeof win.onClosed === 'function') {
      win.onClosed(() => finish(coded('LOGIN_CANCELLED', 'Login cancelled')));
    }
    try {
      const code = await outcome;
      await exchange(code);
    } finally {
      win.close();
    }
  }

  async function refresh() {
    const { clientId, clientSecret } = keys();
    const refreshToken = secrets.get(SOURCE, 'refreshToken');
    if (!refreshToken || !clientId || !clientSecret) {
      await clear();
      return null;
    }
    let reply;
    try {
      reply = await http.postForm(TOKEN_URL, {
        client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken,
      });
      await store(reply);
    } catch (err) {
      // The grant is no longer good: log out. A network failure keeps the login for next time.
      if (err && (err.code === 'KEY_REJECTED' || err.code === 'HTTP_400')) {
        await clear();
        return null;
      }
      throw err;
    }
    return secrets.get(SOURCE, 'accessToken');
  }

  return {
    // Resolves once tokens are stored. LOGIN_CANCELLED when the window closes without a code.
    login() {
      if (!loginInFlight) {
        loginInFlight = runLogin().finally(() => { loginInFlight = null; });
      }
      return loginInFlight;
    },

    async logout() {
      await clear();
    },

    // A valid access token, refreshed when it expires within 60 s; null when logged out.
    async accessToken() {
      const token = secrets.get(SOURCE, 'accessToken');
      if (!token) return null;
      const expiresAt = Number(secrets.get(SOURCE, 'expiresAt'));
      if (Number.isFinite(expiresAt) && expiresAt - now() >= REFRESH_MARGIN_MS) return token;
      if (!refreshInFlight) {
        refreshInFlight = refresh().finally(() => { refreshInFlight = null; });
      }
      return refreshInFlight;
    },

    loggedIn() {
      return !!(secrets.has(SOURCE, 'accessToken') || secrets.has(SOURCE, 'refreshToken'));
    },
  };
}

module.exports = { createFreesoundAuth };
