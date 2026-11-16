'use strict';

// Pure format selection over yt-dlp `-J` output. Main process only, no dependencies.

const QUALITIES = ['best', 2160, 1440, 1080, 720, 480];

// Codec preference at a given height: H.264, then AV1, then VP9 (needs a transcode).
const FAMILIES = [
  { codec: 'avc1', prefixes: ['avc1'] },
  { codec: 'av01', prefixes: ['av01'] },
  { codec: 'vp9', prefixes: ['vp9', 'vp09'] },
];

const present = (codec) => typeof codec === 'string' && codec !== '' && codec !== 'none';
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const familyOf = (vcodec) => {
  const c = String(vcodec).toLowerCase();
  return FAMILIES.find((f) => f.prefixes.some((p) => c.startsWith(p))) || null;
};

function formatsOf(info) {
  const list = info && Array.isArray(info.formats) ? info.formats : [];
  return list.filter((f) => f && f.format_id != null && f.ext !== 'mhtml');
}

const STANDARD = QUALITIES.filter((q) => q !== 'best');

// Effective height: the short side, or the 16:9 height implied by the long side
// when that is larger (letterboxed / 4:3 / vertical content keeps its nominal tier).
const effectiveHeight = (w, h) => Math.max(Math.min(w, h), Math.round(Math.max(w, h) * 9 / 16));
const bucketOf = (eff) => STANDARD.find((q) => eff >= q * 0.95 && eff <= q * 1.1) || null;

// Streams that carry video, with known dimensions and a codec family we can handle.
function videoCandidates(info) {
  const out = [];
  for (const f of formatsOf(info)) {
    if (!present(f.vcodec) || !(f.width > 0) || !(f.height > 0)) continue;
    const family = familyOf(f.vcodec);
    if (!family) continue;
    const eff = effectiveHeight(f.width, f.height);
    out.push({ f, family, eff, bucket: bucketOf(eff), hasAudio: present(f.acodec) });
  }
  return out;
}

function audioCandidates(info) {
  return formatsOf(info).filter((f) => present(f.acodec) && !present(f.vcodec));
}

const bitrate = (f) => num(f.tbr);
const isAac = (f) => present(f.acodec) && String(f.acodec).toLowerCase().startsWith('mp4a');

// SDR, or no dynamic_range reported. Anything else (HDR10, HLG, ...) is HDR,
// which looks washed out on an SDR timeline.
const isSdr = (f) => f.dynamic_range == null || f.dynamic_range === 'SDR';

// Best candidate among `pool` (one height bucket): SDR over HDR (HDR only when
// the bucket has no SDR stream at all), then codec preference, then
// video-only over combined, then highest tbr.
function chooseVideo(pool) {
  const sdr = pool.filter((c) => isSdr(c.f));
  const usable = sdr.length ? sdr : pool;
  for (const family of FAMILIES) {
    let inFamily = usable.filter((c) => c.family === family);
    if (!inFamily.length) continue;
    const videoOnly = inFamily.filter((c) => !c.hasAudio);
    if (videoOnly.length) inFamily = videoOnly;
    return inFamily.reduce((a, b) => (bitrate(b.f) > bitrate(a.f) ? b : a));
  }
  return null;
}

// Resolve a quality key to { height, chosen }. Standard picks report the bucket;
// 'best' with no standard bucket falls back to the tallest effective height.
function resolve(cands, quality) {
  if (quality === 'best') {
    const buckets = cands.map((c) => c.bucket).filter(Boolean);
    if (buckets.length) {
      const height = Math.max(...buckets);
      return { height, chosen: chooseVideo(cands.filter((c) => c.bucket === height)) };
    }
    if (!cands.length) return { height: 0, chosen: null };
    const height = Math.max(...cands.map((c) => c.eff));
    return { height, chosen: chooseVideo(cands.filter((c) => c.eff === height)) };
  }
  const chosen = STANDARD.includes(quality) ? chooseVideo(cands.filter((c) => c.bucket === quality)) : null;
  return { height: quality, chosen };
}

// Audio ranking: non-DRC, higher language_preference, original/default track, higher bitrate.
const isDrc = (f) => /-drc/i.test(String(f.format_id)) || /drc/i.test(String(f.format_note || ''));
const isOriginal = (f) => /original|default/i.test(String(f.format_note || ''));
const langPref = (f) => (typeof f.language_preference === 'number' ? f.language_preference : -1);
const audioBitrate = (f) => num(f.abr) || bitrate(f);
const audioScore = (f) => [isDrc(f) ? 0 : 1, langPref(f), isOriginal(f) ? 1 : 0, audioBitrate(f)];
function betterAudio(a, b) {
  const sa = audioScore(a);
  const sb = audioScore(b);
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sb[i] > sa[i] ? b : a;
  return a;
}

function chooseAudio(info) {
  const cands = audioCandidates(info);
  if (!cands.length) return null;
  const pool = cands.some(isAac) ? cands.filter(isAac) : cands;
  return pool.reduce(betterAudio);
}

function qualityOptions(info) {
  const cands = videoCandidates(info);
  return QUALITIES.map((key) => {
    const { height, chosen } = resolve(cands, key);
    const label = key === 'best' ? (chosen ? `Best (${height}p)` : 'Best') : `${key}p`;
    return {
      key,
      label,
      available: !!chosen,
      converts: !!chosen && chosen.family.codec === 'vp9',
      hdr: !!chosen && !isSdr(chosen.f),
    };
  });
}

const CODEC_LABELS = { avc1: 'H.264', av01: 'AV1', vp9: 'VP9 → H.265' };

// Known byte size of a stream: exact `filesize`, else `filesize_approx`, else null.
function sizeOf(f) {
  if (typeof f.filesize === 'number' && Number.isFinite(f.filesize)) return { bytes: f.filesize, approx: false };
  if (typeof f.filesize_approx === 'number' && Number.isFinite(f.filesize_approx)) return { bytes: f.filesize_approx, approx: true };
  return null;
}

// The qualities a video really has: one entry per standard height bucket that has a
// usable stream, tallest first, with fps, codec and (when known) download size.
function availableQualities(info) {
  const cands = videoCandidates(info);
  const audio = chooseAudio(info);
  const out = [];
  for (const height of STANDARD) {
    const { chosen } = resolve(cands, height);
    if (!chosen) continue;
    const video = chosen.f;
    const fps = num(video.fps);
    const parts = [sizeOf(video)];
    if (!chosen.hasAudio) parts.push(audio ? sizeOf(audio) : null);
    const known = parts.every(Boolean);
    out.push({
      height,
      label: `${height}p${fps > 30 ? Math.round(fps) : ''}`,
      fps,
      codec: chosen.family.codec,
      codecLabel: CODEC_LABELS[chosen.family.codec],
      hdr: !isSdr(video),
      converts: chosen.family.codec === 'vp9',
      sizeBytes: known ? parts.reduce((n, p) => n + p.bytes, 0) : null,
      sizeApprox: known && parts.some((p) => p.approx),
    });
  }
  return out.sort((a, b) => b.height - a.height);
}

function pickFormats(info, quality) {
  const q = typeof quality === 'string' && /^\d+$/.test(quality) ? Number(quality) : quality;
  const { height, chosen } = resolve(videoCandidates(info), q);
  if (!chosen) throw new Error('QUALITY_UNAVAILABLE');

  const codec = chosen.family.codec;
  const video = chosen.f;
  const transcodeVideo = codec === 'vp9';
  const hdr = !isSdr(video);
  const fps = num(video.fps) || null;

  // A combined stream is taken as-is; its own audio decides the audio transcode.
  if (chosen.hasAudio) {
    return {
      formatSpec: String(video.format_id),
      height,
      codec,
      fps,
      hdr,
      transcode: { video: transcodeVideo, audio: !isAac(video) },
    };
  }

  const audio = chooseAudio(info);
  return {
    formatSpec: audio ? `${video.format_id}+${audio.format_id}` : String(video.format_id),
    height,
    codec,
    fps,
    hdr,
    transcode: { video: transcodeVideo, audio: audio ? !isAac(audio) : false },
  };
}

module.exports = { QUALITIES, qualityOptions, pickFormats, availableQualities };
