'use strict';

// Reads latest.json from the latest release's downloads and says whether it is newer than this
// install. Every field of latest.json is untrusted; the links are built here from the version.

const { LATEST_MANIFEST_URL, releaseAssetUrl, releaseTagUrl, parseVersion, compareVersions } = require('./release-info');

const CHECK_INTERVAL_MS = 24 * 3600e3;
const NOTES_LIMIT = 20000;
const UNVERIFIED = "This update couldn't be verified.";

function allowedHost(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return h === 'github.com' || h === 'api.github.com' || h.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

function errorMessage(err) {
  const code = err && err.code;
  if (code === 'NOT_FOUND') return 'No releases have been published yet.';
  if (code === 'RATE_LIMITED' || code === 'KEY_REJECTED') return 'GitHub is busy. Try again in a few minutes.';
  return "Couldn't reach GitHub. Check your internet connection.";
}

function createUpdates({ fetchJson, settings, currentVersion, isDev, now = Date.now }) {
  let lastResult = null;

  // latest.json: { version, notes, publishedAt, size }, the size being the installer's bytes.
  function describe(manifest) {
    const m = manifest && typeof manifest === 'object' ? manifest : {};
    const parsed = parseVersion(m.version);
    if (!parsed || !Number.isSafeInteger(m.size) || m.size <= 0) return { status: 'error', message: UNVERIFIED };
    const latest = parsed.join('.');
    if (compareVersions(latest, currentVersion) <= 0) return { status: 'up-to-date', current: currentVersion, latest };
    const name = `EditingSuite-Setup-${latest}.exe`;
    const asset = { name, url: releaseAssetUrl(latest, name), size: m.size };
    const sha256Url = releaseAssetUrl(latest, `${name}.sha256`);
    if (!allowedHost(asset.url) || !allowedHost(sha256Url)) return { status: 'error', message: UNVERIFIED };
    return {
      status: 'available',
      current: currentVersion,
      latest,
      notes: typeof m.notes === 'string' ? m.notes.slice(0, NOTES_LIMIT) : '',
      publishedAt: typeof m.publishedAt === 'string' ? m.publishedAt : '',
      pageUrl: releaseTagUrl(latest),
      asset,
      sha256Url,
      skipped: latest === settings.get().updateSkippedVersion,
    };
  }

  // A timestamp in the future (clock moved back) counts as due.
  function isRecentlyChecked(at) {
    const age = now() - (at || 0);
    return age >= 0 && age < CHECK_INTERVAL_MS;
  }

  async function check({ manual = false } = {}) {
    if (isDev) return (lastResult = { status: 'dev', current: currentVersion });
    if (!manual) {
      const s = settings.get();
      if (!s.updateCheckOnStartup || isRecentlyChecked(s.updateLastCheckedAt)) return { status: 'skipped-check' };
    }
    try {
      settings.update({ updateLastCheckedAt: now() });
    } catch (err) {
      console.warn('[updates] could not record the check time:', err && err.message);
    }
    try {
      lastResult = describe(await fetchJson(LATEST_MANIFEST_URL));
    } catch (err) {
      lastResult = { status: 'error', message: errorMessage(err) };
    }
    return lastResult;
  }

  return { check, last: () => lastResult };
}

module.exports = { createUpdates, allowedHost };
