'use strict';

// Measures core/music-key.js on real music whose file names state the key and/or tempo,
// like "Deep Night (A#m_Bbm).wav" or "Pulse 120 BPM (Cm).wav". Reads the files only.
//
//   node scripts/bench-music-key.js <folder> [max files, default 80]
//
// Files are picked evenly over the folder and analyzed a few at a time in child processes.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { SAMPLE_RATE, analyzeMusic } = require('../plugin/core/music-key');

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const pc = (s) => (PC[s[0]] + (/[#♯]/.test(s) ? 1 : /.[b♭]/.test(s) ? 11 : 0)) % 12;

// A folder marked "(Major_Minor)" holds sounds that fit both, so only the tonic is judged there.
function expected(file) {
  const name = path.basename(file);
  const dir = path.basename(path.dirname(file));
  const either = /major_minor/i.test(dir);
  const k = /(?:^|[\s_\-([])([A-G][#b]?)\s?(m|min|minor|maj|major)?(?=[)\]_\-.])/.exec(name);
  // The other order: "First Light Major C#_Db.wav".
  const r = /(major_minor|major|minor) ([A-G]#?)(?:_[A-G]b)?\.\w+$/i.exec(name);
  const b = /(\d{2,3})\s?bpm/i.exec(name);
  return {
    key: r ? { tonic: pc(r[2]), minor: /_/.test(r[1]) ? null : /minor/i.test(r[1]) } : k ? { tonic: pc(k[1]), minor: either ? null : /^m(in|$)/.test(k[2] || '') } : null,
    bpm: b ? Number(b[1]) : null,
  };
}

function decode(file) {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-v', 'error', '-nostdin', '-threads', '1', '-i', file, '-vn', '-t', '600', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', '-'],
      { encoding: 'buffer', maxBuffer: 1 << 26, windowsHide: true },
      (err, out) => (err ? reject(err) : resolve(new Int16Array(out.buffer.slice(out.byteOffset, out.byteOffset + (out.length & ~1))))));
  });
}

async function one(file) {
  const t = Date.now();
  const pcm = await decode(file);
  const t2 = Date.now();
  const r = await analyzeMusic(pcm);
  return { file, r, sec: pcm.length / SAMPLE_RATE, decodeMs: t2 - t, ms: Date.now() - t2 };
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(wav|mp3|flac|m4a|aif|aiff|ogg)$/i.test(e.name)) out.push(p);
  }
  return out;
}

async function main() {
  if (process.argv[2] === '--files') {
    for (const f of process.argv.slice(3)) {
      try { console.log(JSON.stringify(await one(f))); } catch (e) { console.log(JSON.stringify({ file: f, error: e.message })); }
    }
    return;
  }
  const max = Number(process.argv[3]) || 80;
  const all = walk(process.argv[2]).filter((f) => { const x = expected(f); return x.key || x.bpm; });
  const files = all.filter((_, i) => Math.floor((i * max) / all.length) !== Math.floor(((i - 1) * max) / all.length));
  const n = Math.min(4, Math.max(1, Math.floor(os.cpus().length / 2)));
  const groups = Array.from({ length: n }, (_, g) => files.filter((_f, i) => i % n === g)).filter((g) => g.length);
  const outs = await Promise.all(groups.map((g) => new Promise((resolve, reject) => {
    execFile(process.execPath, [__filename, '--files', ...g], { maxBuffer: 1 << 24 }, (err, out) => (err ? reject(err) : resolve(out)));
  })));
  const tally = { exact: 0, relative: 0, fifth: 0, parallel: 0, other: 0, none: 0 };
  const conf = {};
  const bpm = { right: 0, 'half/double': 0, wrong: 0, none: 0 };
  let ms = 0;
  let sec = 0;
  for (const line of outs.join('').split('\n').filter(Boolean)) {
    const o = JSON.parse(line);
    const name = path.basename(o.file);
    if (o.error) { console.log('ERR ', name, o.error); continue; }
    ms += o.ms; sec += o.sec;
    const x = expected(o.file);
    let how = '-';
    if (x.key) {
      if (!o.r.key) how = 'none';
      else {
        const [note, mode] = o.r.key.name.split(' ');
        const d = (pc(note) - x.key.tonic + 12) % 12;
        const same = x.key.minor === null || (mode === 'minor') === x.key.minor;
        how = same && d === 0 ? 'exact' : !same && d === (x.key.minor ? 3 : 9) ? 'relative' : same && (d === 5 || d === 7) ? 'fifth' : !same && d === 0 ? 'parallel' : 'other';
        const c = (conf[o.r.key.confidence] = conf[o.r.key.confidence] || { exact: 0, of: 0 });
        c.of += 1;
        if (how === 'exact') c.exact += 1;
      }
      tally[how] += 1;
    }
    let bp = '-';
    if (x.bpm) {
      const near = (v) => o.r.bpm !== null && Math.abs(o.r.bpm - v) <= 1.5;
      bp = o.r.bpm === null ? 'none' : near(x.bpm) ? 'right' : near(x.bpm * 2) || near(x.bpm / 2) ? 'half/double' : 'wrong';
      bpm[bp] += 1;
    }
    console.log(`${how.padEnd(9)}${bp.padEnd(12)}${o.r.key ? `${o.r.key.name} (${o.r.key.confidence})` : 'no key'} ${o.r.bpm}  <- ${name}`);
  }
  console.log({ labelled: all.length, tested: files.length, key: tally, exactByConfidence: conf, bpm, msPerMinuteOfAudio: Math.round(ms / (sec / 60)) });
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
