'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SAMPLE_RATE, VERSION, analyzeMusic, keyFromChroma, describeKey } = require('../plugin/core/music-key');

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

// I-IV-V-I (or i-iv-V-i), one chord per two beats, each note with a few overtones.
function song({ tonic, minor = false, bpm = 120, sec = 24, cents = 0 }) {
  const out = new Float32Array(sec * SAMPLE_RATE);
  const third = minor ? 3 : 4;
  const chords = [[0, third, 7], [5, 5 + third, 12], [7, 11, 14], [0, third, 7]];
  const beat = 60 / bpm;
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-5 * (t % beat));
    for (const n of chords[Math.floor(t / (2 * beat)) % 4]) {
      const f = 440 * 2 ** ((48 + tonic + n + cents / 100 - 69) / 12);
      for (let h = 1; h <= 4; h += 1) out[i] += (0.08 * env * Math.sin(2 * Math.PI * f * h * t)) / h;
    }
  }
  return out;
}

test('hears all 24 keys', async () => {
  for (let tonic = 0; tonic < 12; tonic += 1) {
    for (const minor of [false, true]) {
      const { key } = await analyzeMusic(song({ tonic, minor, sec: 10 }));
      assert.equal(key.name, describeKey(tonic, minor ? 'minor' : 'major').name);
    }
  }
});

test('hears the key of a recording that is not tuned to A = 440', async () => {
  for (const cents of [-40, 40]) assert.equal((await analyzeMusic(song({ tonic: 2, cents }))).key.name, 'D major');
});

test('hears the tempo', async () => {
  for (const bpm of [80, 90, 120, 140]) {
    const r = await analyzeMusic(song({ tonic: 0, bpm }));
    assert.ok(Math.abs(r.bpm - bpm) <= 1, `${bpm} heard as ${r.bpm}`);
  }
});

test('Camelot codes: relative keys share a number', () => {
  assert.deepEqual(describeKey(0, 'major'), { name: 'C major', camelot: '8B' });
  assert.deepEqual(describeKey(9, 'minor'), { name: 'A minor', camelot: '8A' });
  for (let t = 0; t < 12; t += 1) {
    assert.equal(parseInt(describeKey(t, 'major').camelot, 10), parseInt(describeKey((t + 9) % 12, 'minor').camelot, 10), NAMES[t]);
  }
});

test('silence, an empty file and a steady hum give no made-up tempo', async () => {
  assert.deepEqual(await analyzeMusic(new Float32Array(0)), { v: VERSION, key: null, bpm: null });
  assert.deepEqual(await analyzeMusic(new Float32Array(SAMPLE_RATE * 12)), { v: VERSION, key: null, bpm: null });
  const hum = Float32Array.from({ length: SAMPLE_RATE * 12 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE));
  assert.equal((await analyzeMusic(hum)).bpm, null);
});

test('lets other work run meanwhile, and stops when aborted', async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(analyzeMusic(song({ tonic: 0, sec: 120 }), { signal: ac.signal }), /CANCELLED/);
});

test('the percentage is high for a clear key, low for a doubtful one, and never certain', () => {
  const clear = keyFromChroma([5, 2, 3.5, 2, 4.5, 4, 2, 4.5, 2, 3.5, 1.5, 4]);
  assert.equal(clear.name, 'C major');
  assert.ok(clear.percent >= 60 && clear.percent <= 95 && clear.alt.percent < clear.percent);
  const fifth = keyFromChroma([1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]); // only C and G: major or minor?
  assert.ok(fifth.percent < 60, String(fifth.percent));
  assert.equal(fifth.confidence, 'low');
});
