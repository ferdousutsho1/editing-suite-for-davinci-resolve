'use strict';

// Asks GitHub for the latest release and says whether it is newer than this install.
// Everything in the release is untrusted: asset links must be https on GitHub's own hosts.

const { LATEST_URL, RELEASES_PAGE, parseVersion, compareVersions } = require('./release-info');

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

// The installer and its checksum, looked up by exact name. Null if either is missing.
function pickAsset(release, version) {
  const assets = release && Array.isArray(release.assets) ? release.assets : [];
  const exeName = `EditingSuite-Setup-${version}.exe`;
  const exe = assets.find((a) => a && a.name === exeName);
  const sha = assets.find((a) => a && a.name === `${exeName}.sha256`);
  if (!exe || !sha || typeof exe.browser_download_url !== 'string' || typeof sha.browser_download_url !== 'string') return null;
  return {
    asset: { name: exe.name, url: exe.browser_download_url, size: Number(exe.size) || 0 },
    sha256Url: sha.browser_download_url,
  };
}

function createUpdates({ fetchJson, settings, currentVersion, isDev, now = Date.now }) {
  let lastResult = null;

  function describe(release) {
    const parsed = parseVersion(release && release.tag_name);
    if (!parsed) return { status: 'error', message: UNVERIFIED };
    const latest = parsed.join('.');
    if (compareVersions(latest, currentVersion) <= 0) return { status: 'up-to-date', current: currentVersion, latest };
    const picked = pickAsset(release, latest);
    if (!picked || !allowedHost(picked.asset.url) || !allowedHost(picked.sha256Url)) return { status: 'error', message: UNVERIFIED };
    const htmlUrl = typeof release.html_url === 'string' ? release.html_url : '';
    return {
      status: 'available',
      current: currentVersion,
      latest,
      notes: typeof release.body === 'string' ? release.body.slice(0, NOTES_LIMIT) : '',
      publishedAt: typeof release.published_at === 'string' ? release.published_at : '',
      pageUrl: htmlUrl.startsWith('https://github.com/') ? htmlUrl : RELEASES_PAGE,
      asset: picked.asset,
      sha256Url: picked.sha256Url,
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
      lastResult = describe(await fetchJson(LATEST_URL));
    } catch (err) {
      lastResult = { status: 'error', message: errorMessage(err) };
    }
    return lastResult;
  }

  return { check, last: () => lastResult };
}

module.exports = { createUpdates, pickAsset, allowedHost };
