'use strict';

// Downloads the installer from a GitHub release, checks it against its published sha256,
// and runs it elevated. Main process only. Every URL is untrusted: each one, every redirect
// hop included, must be https on GitHub's own hosts (allowedHost).

const crypto = require('crypto');
const { EventEmitter } = require('events');
const os = require('os');
const path = require('path');
const { fetchToFile } = require('./tools');
const { allowedHost } = require('./updates');
const { parseVersion, compareVersions } = require('./release-info');

const UPDATES_DIR = path.join(os.tmpdir(), 'EditingSuite', 'updates');
const UNVERIFIED = "This update couldn't be verified.";
const INSTALLER_NAME = /^EditingSuite-Setup-(\d+\.\d+\.\d+)\.exe$/;
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 15 * 60e3;
const DOWNLOAD_STALL_MS = 30e3;
const TEXT_MAX_BYTES = 4096;
const TEXT_TIMEOUT_MS = 30e3;

const unverified = () => Object.assign(new Error(UNVERIFIED), { code: 'VERIFY_FAILED' });

function sha256File(file, fs = require('fs')) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(file);
    input.on('error', reject);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

// An https.get that refuses any hop, redirects included, to a host allowedHost rejects.
function guardedGet(get) {
  return (target, opts, cb) => {
    if (!allowedHost(target)) {
      const req = new EventEmitter();
      req.destroy = () => {};
      process.nextTick(() => req.emit('error', unverified()));
      return req;
    }
    return get(target, opts, cb);
  };
}

// GETs a small text file (the .sha256) from GitHub. Every hop must pass allowedHost; a body
// over TEXT_MAX_BYTES is refused as unverified.
function fetchText(url, { get = require('https').get, timeoutMs = TEXT_TIMEOUT_MS, signal } = {}) {
  const guarded = guardedGet(get);
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    let res = null;
    let timer = null;
    const onAbort = () => finish(new Error('CANCELLED'));
    const finish = (err, text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) {
        if (res) res.destroy();
        if (req) req.destroy();
        reject(err);
      } else {
        resolve(text);
      }
    };
    if (signal && signal.aborted) { finish(new Error('CANCELLED')); return; }
    if (signal) signal.addEventListener('abort', onAbort);
    timer = setTimeout(() => finish(Object.assign(new Error('No answer in time'), { code: 'TIMEOUT' })), timeoutMs);
    const request = (u, redirectsLeft) => {
      req = guarded(u, { headers: { 'User-Agent': 'editing-suite' } }, (r) => {
        if (settled) { r.resume(); return; }
        res = r;
        const status = r.statusCode || 0;
        if (status >= 300 && status < 400 && r.headers.location) {
          r.resume();
          if (redirectsLeft <= 0) {
            finish(Object.assign(new Error('Too many redirects'), { code: 'TOO_MANY_REDIRECTS' }));
            return;
          }
          let next;
          try { next = new URL(r.headers.location, u).toString(); } catch { finish(unverified()); return; }
          request(next, redirectsLeft - 1);
          return;
        }
        if (status < 200 || status >= 300) {
          r.resume();
          finish(Object.assign(new Error(`HTTP ${status}`), { code: `HTTP_${status}` }));
          return;
        }
        const chunks = [];
        let received = 0;
        r.on('data', (chunk) => {
          received += chunk.length;
          if (received > TEXT_MAX_BYTES) { finish(unverified()); return; }
          chunks.push(chunk);
        });
        r.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')));
        r.on('error', finish);
      });
      req.on('error', finish);
    };
    request(url, MAX_REDIRECTS);
  });
}

function removeQuietly(fs, file) {
  try { fs.rmSync(file, { force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* best effort */ }
}

// Resolves to the path of the downloaded installer once its size and sha256 match.
async function downloadInstaller({
  asset, sha256Url, dir = UPDATES_DIR, get = require('https').get, fetchText, fs = require('fs'), onProgress, signal,
}) {
  const { name, url, size } = asset || {};
  if (typeof name !== 'string' || !INSTALLER_NAME.test(name) || !allowedHost(url) || !allowedHost(sha256Url)
    || !Number.isSafeInteger(size) || size <= 0) {
    throw unverified();
  }
  const expected = String(await fetchText(sha256Url, { signal })).trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{64}$/i.test(expected)) throw unverified();

  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const part = `${file}.part`;
  try {
    await fetchToFile(url, part, {
      get: guardedGet(get), timeoutMs: DOWNLOAD_TIMEOUT_MS, stallMs: DOWNLOAD_STALL_MS, maxRedirects: MAX_REDIRECTS,
      name: 'the update', httpsOnly: true, maxBytes: size + 1024, onProgress, signal,
    });
    fs.renameSync(part, file);
  } catch (err) {
    removeQuietly(fs, part);
    throw err && err.code === 'FILE_TOO_LARGE' ? unverified() : err;
  }

  let ok = false;
  try {
    ok = fs.statSync(file).size === size && (await sha256File(file, fs)).toLowerCase() === expected.toLowerCase();
  } catch { /* unreadable: not verified */ }
  if (!ok) {
    removeQuietly(fs, file);
    throw unverified();
  }
  return file;
}

// Constant text: the installer path arrives only through $env:ES_INSTALLER.
// A declined UAC prompt throws Win32 error 1223 (ERROR_CANCELLED); any other failure is ERROR.
// -Verb RunAs -Wait can lose the exit code, so the handle is cached before waiting.
const LAUNCH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'try {',
  "  $p = Start-Process -FilePath $env:ES_INSTALLER -ArgumentList '/SILENT','/SUPPRESSMSGBOXES','/NORESTART' -Verb RunAs -PassThru",
  '  $null = $p.Handle',
  '  $p.WaitForExit()',
  "  if (\"$($p.ExitCode)\" -match '^-?\\d+$') { Write-Output ('EXIT:' + $p.ExitCode) } else { Write-Output 'EXIT:unknown' }",
  '} catch {',
  '  $e = $_.Exception',
  '  if (@($e.NativeErrorCode, $e.InnerException.NativeErrorCode) -contains 1223) { Write-Output \'CANCELLED\' } else { Write-Output \'ERROR\' }',
  '}',
].join('\n');

function launchInstaller(file, { spawn = require('child_process').spawn } = {}) {
  return new Promise((resolve) => {
    const failed = { ok: false, code: 'FAILED' };
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', LAUNCH_SCRIPT], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, ES_INSTALLER: file },
      });
    } catch {
      done(failed);
      return;
    }
    let out = '';
    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (s) => { out += s; });
    }
    child.on('error', () => done(failed));
    child.on('close', () => {
      const exit = /^EXIT:(-?\d+)\s*$/m.exec(out);
      if (exit) {
        const exitCode = Number(exit[1]);
        done(exitCode === 0 ? { ok: true } : { ok: false, code: 'FAILED', exitCode });
      } else if (/^CANCELLED\s*$/m.test(out)) {
        done({ ok: false, code: 'CANCELLED' });
      } else {
        done(failed);
      }
    });
  });
}

// Deletes installers for this version or older, and every unfinished download.
function cleanupOld(dir, currentVersion, fs = require('fs')) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  const current = parseVersion(currentVersion) ? currentVersion : null;
  for (const n of names) {
    const m = INSTALLER_NAME.exec(n);
    const old = m && current && parseVersion(m[1]) && compareVersions(m[1], current) <= 0;
    if (old || n.endsWith('.part')) removeQuietly(fs, path.join(dir, n));
  }
}

module.exports = { UPDATES_DIR, downloadInstaller, fetchText, sha256File, launchInstaller, cleanupOld };
