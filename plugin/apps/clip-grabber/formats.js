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

// Streams that carry video, with known dimensions and a codec family we can handle.
function videoCandidates(info) {
  const out = [];
  for (const f of formatsOf(info)) {
    if (!present(f.vcodec) || !(f.width > 0) || !(f.height > 0)) continue;
    const family = familyOf(f.vcodec);
    if (!family) continue;
    out.push({ f, family, height: Math.min(f.width, f.height), hasAudio: present(f.acodec) });
  }
  return out;
}

function audioCandidates(info) {
  return formatsOf(info).filter((f) => present(f.acodec) && !present(f.vcodec));
}

const bitrate = (f) => num(f.tbr);
const isAac = (f) => present(f.acodec) && String(f.acodec).toLowerCase().startsWith('mp4a');

// Best candidate at a height: codec preference, video-only over combined, then highest tbr.
function chooseVideo(cands, height) {
  const atHeight = cands.filter((c) => c.height === height);
  for (const family of FAMILIES) {
    let inFamily = atHeight.filter((c) => c.family === family);
    if (!inFamily.length) continue;
    const videoOnly = inFamily.filter((c) => !c.hasAudio);
    if (videoOnly.length) inFamily = videoOnly;
    return inFamily.reduce((a, b) => (bitrate(b.f) > bitrate(a.f) ? b : a));
  }
  return null;
}

function chooseAudio(info) {
  const cands = audioCandidates(info);
  if (!cands.length) return null;
  const abr = (f) => num(f.abr) || bitrate(f);
  const pool = cands.some(isAac) ? cands.filter(isAac) : cands;
  return pool.reduce((a, b) => (abr(b) > abr(a) ? b : a));
}

function bestHeight(cands) {
  return cands.reduce((m, c) => Math.max(m, c.height), 0);
}

function qualityOptions(info) {
  const cands = videoCandidates(info);
  const top = bestHeight(cands);
  return QUALITIES.map((key) => {
    const height = key === 'best' ? top : key;
    const chosen = height ? chooseVideo(cands, height) : null;
    const label = key === 'best' ? (top ? `Best (${top}p)` : 'Best') : `${key}p`;
    return { key, label, available: !!chosen, converts: !!chosen && chosen.family.codec === 'vp9' };
  });
}

function pickFormats(info, quality) {
  const cands = videoCandidates(info);
  const height = quality === 'best' ? bestHeight(cands) : quality;
  const chosen = height ? chooseVideo(cands, height) : null;
  if (!chosen) throw new Error('QUALITY_UNAVAILABLE');

  const codec = chosen.family.codec;
  const video = chosen.f;
  const transcodeVideo = codec === 'vp9';

  // A combined stream is taken as-is; its own audio decides the audio transcode.
  if (chosen.hasAudio) {
    return {
      formatSpec: String(video.format_id),
      height: chosen.height,
      codec,
      transcode: { video: transcodeVideo, audio: !isAac(video) },
    };
  }

  const audio = chooseAudio(info);
  return {
    formatSpec: audio ? `${video.format_id}+${audio.format_id}` : String(video.format_id),
    height: chosen.height,
    codec,
    transcode: { video: transcodeVideo, audio: audio ? !isAac(audio) : false },
  };
}

module.exports = { QUALITIES, qualityOptions, pickFormats };
