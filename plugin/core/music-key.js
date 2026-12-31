'use strict';

// Musical key and tempo of a piece of music, from mono PCM samples. Pure JavaScript, no
// dependencies, no disk access.
//
//   Key:   a spectrum every 0.19 s -> its peaks folded onto the 12 notes (after estimating
//          how far the recording is from A = 440 Hz) -> compared with the note pattern of
//          all 24 major and minor keys.
//   Tempo: how much the spectrum rises every 23 ms (note and drum onsets) -> the beat
//          period at which those onsets repeat best.
//
// It is an estimate. `percent` is how likely the key is right, and `alt` is the runner-up
// with its own percent (often the relative key, which uses the same notes).

const SAMPLE_RATE = 11025; // what the caller must decode to
const NOTES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const MINOR_NOTES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];
// Camelot wheel numbers by tonic, C first.
const CAMELOT_MAJOR = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
const CAMELOT_MINOR = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];

// How much each scale step (from the tonic) is heard in a key: Temperley's revised profiles.
const MAJOR = [5, 2, 3.5, 2, 4.5, 4, 2, 4.5, 2, 3.5, 1.5, 4];
const MINOR = [5, 2, 3.5, 4.5, 2, 4, 2, 4.5, 3.5, 2, 1.5, 4];

// Turns the 24 comparisons into percentages that match how often the key is right: fitted on
// 1310 labelled files of 110 sounds, checked on sounds left out of the fit (keys given
// 40-60% were right 50% of the time, 75-90%: 85%, over 90%: 88%, hence the cap).
const SHARPNESS = 14.5;
const MAX_PERCENT = 95;
// Raised when results change, so ones saved by an older version are worked out again.
const VERSION = 2;

const KEY_FFT = 8192;
const KEY_HOP = 2048;
const MIN_HZ = 60;
const MAX_HZ = 2000;
const TUNING_BINS = 20; // 5-cent steps
// A note also sounds at 2, 3, 4... times its frequency, and the 3rd of those is another
// note (a fifth up). So a peak also counts, less and less, for the notes it may be an
// overtone of. Measured on labelled music (scripts/bench-music-key.js).
const OVERTONES = 8;
const OVERTONE_DECAY = 0.65;
const LOWEST_MIDI = 23;

const BEAT_FFT = 512;
const BEAT_HOP = 256;
const MIN_BPM = 60;
const MAX_BPM = 190;
const PREFERRED_BPM = 115;
const MIN_ONSET = 0.05; // the strongest onset, as a share of the average sound

const YIELD_MS = 12; // the longest stretch of work before the caller's thread gets a turn

// In-place radix-2 FFT of a fixed size.
function createFft(n) {
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i += 1) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i += 1) {
    let r = 0;
    for (let b = 0; b < bits; b += 1) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    rev[i] = r;
  }
  return (re, im) => {
    for (let i = 0; i < n; i += 1) {
      const j = rev[i];
      if (j > i) {
        const a = re[i]; re[i] = re[j]; re[j] = a;
        const b = im[i]; im[i] = im[j]; im[j] = b;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k += 1) {
          const c = cos[k * step];
          const s = sin[k * step];
          const p = start + k;
          const q = p + half;
          const tr = re[q] * c + im[q] * s;
          const ti = im[q] * c - re[q] * s;
          re[q] = re[p] - tr;
          im[q] = im[p] - ti;
          re[p] += tr;
          im[p] += ti;
        }
      }
    }
  };
}

function hann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i += 1) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

// Returns an async function that lets other work run once YIELD_MS have passed, and
// throws CANCELLED once `signal` is aborted.
function createBreather(signal) {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < YIELD_MS) return;
    await new Promise((resolve) => { setImmediate(resolve); });
    if (signal && signal.aborted) throw new Error('CANCELLED');
    last = Date.now();
  };
}

// Magnitude spectra of `size` samples every `hop`, handed to onFrame(magnitudes).
async function eachSpectrum(samples, size, hop, breathe, onFrame) {
  const fft = createFft(size);
  const win = hann(size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const mag = new Float64Array(size / 2);
  for (let at = 0; at + size <= samples.length; at += hop) {
    for (let i = 0; i < size; i += 1) { re[i] = samples[at + i] * win[i]; im[i] = 0; }
    fft(re, im);
    for (let i = 0; i < size / 2; i += 1) mag[i] = Math.hypot(re[i], im[i]);
    onFrame(mag);
    await breathe();
  }
}

// The 12 note strengths (C first), or null when nothing pitched is heard.
async function chromaOf(samples, sampleRate, breathe) {
  const lo = Math.max(2, Math.floor((MIN_HZ * KEY_FFT) / sampleRate));
  const hi = Math.min(KEY_FFT / 2 - 2, Math.ceil((MAX_HZ * KEY_FFT) / sampleRate));
  const frames = []; // per frame: [midi, weight, midi, weight, ...]
  const tuning = new Float64Array(TUNING_BINS);
  await eachSpectrum(samples, KEY_FFT, KEY_HOP, breathe, (mag) => {
    let max = 0;
    for (let i = lo; i <= hi; i += 1) if (mag[i] > max) max = mag[i];
    if (max < 0.5) return; // silence
    const peaks = [];
    for (let i = lo; i <= hi; i += 1) {
      const m = mag[i];
      if (m < max * 0.01 || m <= mag[i - 1] || m < mag[i + 1]) continue;
      // The true frequency lies between bins: fit a parabola through the log magnitudes.
      const a = Math.log(mag[i - 1] + 1e-9);
      const b = Math.log(m + 1e-9);
      const c = Math.log(mag[i + 1] + 1e-9);
      const d = a - 2 * b + c;
      const shift = d < 0 ? (0.5 * (a - c)) / d : 0;
      const midi = 69 + 12 * Math.log2((((i + shift) * sampleRate) / KEY_FFT) / 440);
      const weight = Math.sqrt(m / max);
      peaks.push(midi, weight);
      const cents = midi - Math.round(midi) + 0.5; // 0..1, 0.5 = in tune
      tuning[Math.min(TUNING_BINS - 1, Math.floor(cents * TUNING_BINS))] += weight;
    }
    if (peaks.length) frames.push(peaks);
  });
  if (!frames.length) return null;

  // The tuning as a circular mean, so a recording 45 cents sharp isn't split over two notes.
  let x = 0;
  let y = 0;
  for (let i = 0; i < TUNING_BINS; i += 1) {
    const angle = 2 * Math.PI * ((i + 0.5) / TUNING_BINS - 0.5);
    x += tuning[i] * Math.cos(angle);
    y += tuning[i] * Math.sin(angle);
  }
  const offset = Math.atan2(y, x) / (2 * Math.PI);

  const chroma = new Float64Array(12);
  const one = new Float64Array(12);
  for (const peaks of frames) {
    one.fill(0);
    for (let i = 0; i < peaks.length; i += 2) {
      let weight = peaks[i + 1];
      for (let h = 1; h <= OVERTONES; h += 1) {
        const midi = peaks[i] - offset - 12 * Math.log2(h);
        if (midi < LOWEST_MIDI) break;
        const note = Math.round(midi);
        one[((note % 12) + 12) % 12] += weight * Math.max(0, 1 - 2 * Math.abs(midi - note));
        weight *= OVERTONE_DECAY;
      }
    }
    // Every frame counts the same, so a loud chorus doesn't outvote the rest.
    let sum = 0;
    for (const v of one) sum += v;
    if (sum > 0) for (let n = 0; n < 12; n += 1) chroma[n] += one[n] / sum;
  }
  return chroma;
}

function correlation(chroma, profile, tonic) {
  let mc = 0;
  let mp = 0;
  for (let i = 0; i < 12; i += 1) { mc += chroma[i] / 12; mp += profile[i] / 12; }
  let top = 0;
  let cc = 0;
  let pp = 0;
  for (let i = 0; i < 12; i += 1) {
    const c = chroma[(tonic + i) % 12] - mc;
    const p = profile[i] - mp;
    top += c * p;
    cc += c * c;
    pp += p * p;
  }
  return cc > 0 ? top / Math.sqrt(cc * pp) : 0;
}

function describeKey(tonic, mode) {
  const minor = mode === 'minor';
  return {
    name: `${(minor ? MINOR_NOTES : NOTES)[tonic]} ${mode}`,
    camelot: minor ? `${CAMELOT_MINOR[tonic]}A` : `${CAMELOT_MAJOR[tonic]}B`,
  };
}

// {name, camelot, percent, confidence: 'high'|'medium'|'low', alt: {name, camelot, percent}} or null.
function keyFromChroma(chroma) {
  if (!chroma) return null;
  const scores = [];
  for (let t = 0; t < 12; t += 1) {
    scores.push({ tonic: t, mode: 'major', r: correlation(chroma, MAJOR, t) });
    scores.push({ tonic: t, mode: 'minor', r: correlation(chroma, MINOR, t) });
  }
  scores.sort((a, b) => b.r - a.r);
  const [best, next] = scores;
  if (!(best.r > 0.2)) return null; // no key stands out: noise, drums, speech
  // Each key's share of the total, so a close runner-up lowers it.
  let total = 0;
  for (const k of scores) total += Math.exp((k.r - best.r) * SHARPNESS);
  const percent = (k) => Math.min(MAX_PERCENT, Math.round((100 * Math.exp((k.r - best.r) * SHARPNESS)) / total));
  const sure = percent(best);
  return {
    ...describeKey(best.tonic, best.mode),
    percent: sure,
    confidence: sure >= 80 ? 'high' : sure >= 60 ? 'medium' : 'low',
    alt: { ...describeKey(next.tonic, next.mode), percent: percent(next) },
  };
}

// Beats per minute (a whole number), or null when no steady beat is heard.
async function tempoOf(samples, sampleRate, breathe) {
  const onsets = [];
  let prev = null;
  let loudness = 0;
  await eachSpectrum(samples, BEAT_FFT, BEAT_HOP, breathe, (mag) => {
    const now = new Float64Array(mag.length);
    let rise = 0;
    for (let i = 1; i < mag.length; i += 1) {
      now[i] = Math.log1p(10 * mag[i]);
      loudness += now[i];
      if (prev && now[i] > prev[i]) rise += now[i] - prev[i];
    }
    onsets.push(prev ? rise : 0);
    prev = now;
  });
  const rate = sampleRate / BEAT_HOP;
  const n = onsets.length;
  if (n < rate * 8) return null; // too short to hear a tempo

  // Take away the local average, so only the onsets stand out.
  const half = Math.round(rate * 0.5);
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) sums[i + 1] = sums[i] + onsets[i];
  const env = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    env[i] = Math.max(0, onsets[i] - (sums[b] - sums[a]) / (b - a));
  }

  // A held note only ripples; without real onsets any "tempo" would be made up.
  let strongest = 0;
  for (const v of env) if (v > strongest) strongest = v;
  if (!(strongest > MIN_ONSET * (loudness / n))) return null;

  // How well the onsets repeat after `lag` frames, up to four beats of the slowest tempo.
  const maxLag = Math.min(n - 1, Math.ceil((rate * 60 * 4) / MIN_BPM) + 2);
  const ac = new Float64Array(maxLag + 1);
  let mean = 0;
  for (const v of env) mean += v / n;
  let power = 0;
  for (const v of env) power += (v - mean) * (v - mean);
  if (!(power > 0)) return null;
  for (let lag = 1; lag <= maxLag; lag += 1) {
    let s = 0;
    for (let i = lag; i < n; i += 1) s += (env[i] - mean) * (env[i - lag] - mean);
    ac[lag] = (s / (n - lag)) / (power / n);
    await breathe();
  }
  const at = (lag) => {
    const i = Math.floor(lag);
    return i + 1 > maxLag ? 0 : ac[i] + (ac[i + 1] - ac[i]) * (lag - i);
  };

  // A beat also repeats after 2, 3 and 4 beats; tempos near the usual ones are preferred,
  // which settles most half/double-time doubts. Three quarters of a beat repeats as
  // steadily as the beat does (90 would read as 120), but only the beat splits in halves.
  let best = null;
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += 0.25) {
    const lag = (rate * 60) / bpm;
    const strength = (at(lag) + at(2 * lag) + at(3 * lag) + at(4 * lag)) / 4;
    const halves = (at(lag / 2) + at(lag / 4)) / 2;
    const octaves = Math.log2(bpm / PREFERRED_BPM);
    const score = (strength + 0.5 * halves) * Math.exp(-0.5 * (octaves / 0.8) ** 2);
    if (!best || score > best.score) best = { bpm, score, strength };
  }
  return best && best.strength > 0.08 ? Math.round(best.bpm) : null;
}

/**
 * @param {Float32Array|Int16Array} samples mono, at SAMPLE_RATE, -1..1 (Int16 is scaled)
 * @param {{signal?: AbortSignal}} opts
 * @returns {Promise<{v: number, key: object|null, bpm: number|null}>} rejects with CANCELLED on abort
 */
async function analyzeMusic(samples, { signal } = {}) {
  let pcm = samples;
  if (samples instanceof Int16Array) {
    pcm = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) pcm[i] = samples[i] / 32768;
  }
  const breathe = createBreather(signal);
  const key = keyFromChroma(await chromaOf(pcm, SAMPLE_RATE, breathe));
  const bpm = await tempoOf(pcm, SAMPLE_RATE, breathe);
  return { v: VERSION, key, bpm };
}

// Whether a saved result came from this version of the detector.
const isCurrent = (music) => !!music && music.v === VERSION;

module.exports = { SAMPLE_RATE, VERSION, isCurrent, analyzeMusic, keyFromChroma, describeKey };
