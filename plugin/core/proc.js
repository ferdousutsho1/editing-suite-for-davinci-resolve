'use strict';

// Child-process runner for the main process: no shell, hidden window, line-oriented
// stdout, and cancellation that kills the whole process tree (yt-dlp spawns ffmpeg).

const { spawn } = require('child_process');

// How long to wait for the killed process to actually exit before rejecting anyway.
const KILL_GRACE_MS = 3000;

function killTree(child) {
  if (process.platform === 'win32') {
    try {
      const k = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => {
        try { child.kill(); } catch { /* already gone */ }
      });
    } catch {
      try { child.kill(); } catch { /* already gone */ }
    }
  } else {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

function run(cmd, args = [], { signal, onLine, cwd, onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('CANCELLED'));
      return;
    }

    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, cwd });
    } catch (err) {
      reject(err);
      return;
    }

    // Let the caller adjust the live child (e.g. lower its priority); never let it break the run.
    if (onSpawn) {
      try { onSpawn(child); } catch { /* ignore consumer errors */ }
    }

    let stdout = '';
    let stderr = '';
    let pending = '';
    let cancelled = false;
    let settled = false;
    let graceTimer = null;

    // A throwing consumer must not take down the process, and nothing is delivered after cancel.
    const emit = (line) => {
      if (!onLine || cancelled) return;
      try { onLine(line); } catch { /* ignore consumer errors */ }
    };

    const emitLines = () => {
      const parts = pending.split('\n');
      pending = parts.pop();
      for (const l of parts) emit(l.replace(/\r$/, ''));
    };

    const onAbort = () => {
      if (cancelled || settled) return;
      cancelled = true;
      killTree(child);
      // Reject once the process is really gone (so file handles are released),
      // but never hang if it refuses to die.
      graceTimer = setTimeout(() => finish(() => reject(new Error('CANCELLED'))), KILL_GRACE_MS);
    };

    const finish = (fn) => {
      if (settled) return;
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      fn();
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      pending += chunk;
      emitLines();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    child.on('error', (err) => finish(() => reject(cancelled ? new Error('CANCELLED') : err)));
    child.on('close', (code) => {
      if (pending !== '') emit(pending.replace(/\r$/, ''));
      finish(() => (cancelled ? reject(new Error('CANCELLED')) : resolve({ code, stdout, stderr })));
    });
  });
}

module.exports = { run };
