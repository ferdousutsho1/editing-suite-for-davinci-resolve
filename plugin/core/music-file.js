'use strict';

// Hears the key and tempo of an audio file: ffmpeg decodes it to a temporary raw file,
// core/music-key.js listens to that, and the raw file is removed. Main process only.

const fs = require('fs');
const musicKey = require('./music-key');

const MAX_SEC = 600; // ten minutes are plenty to hear the key and tempo

// Mono 16-bit samples. A file, not stdout: proc.run reads stdout as text.
function buildPcmArgs(input, output) {
  return [
    '-hide_banner', '-nostdin', '-nostats',
    '-threads', '2',
    '-i', input,
    '-vn', '-t', String(MAX_SEC), '-ac', '1', '-ar', String(musicKey.SAMPLE_RATE), '-f', 's16le', '-y',
    output,
  ];
}

/**
 * @param {string} input the audio file
 * @param {string} pcm where the raw samples may go meanwhile
 * @param {object} deps {decode(args) -> Promise (rejects on failure), signal?, readBytes?, analyzeMusic?, unlink?}
 * @returns {Promise<{key: object|null, bpm: number|null}>}
 */
async function hearFile(input, pcm, {
  decode, signal,
  readBytes = (file) => fs.promises.readFile(file),
  analyzeMusic = musicKey.analyzeMusic,
  unlink = fs.unlinkSync,
}) {
  try {
    await decode(buildPcmArgs(input, pcm));
    const bytes = await readBytes(pcm);
    // Copied, so the samples start on an even byte whatever pool the buffer came from.
    const samples = new Int16Array(new Uint8Array(bytes.subarray(0, bytes.length - (bytes.length % 2))).buffer);
    return await analyzeMusic(samples, { signal });
  } finally {
    try { unlink(pcm); } catch { /* never written, or already gone */ }
  }
}

module.exports = { buildPcmArgs, hearFile };
