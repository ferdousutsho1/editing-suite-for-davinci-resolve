'use strict';

// What Open Shelf does to a downloaded file before it is filed, and the ffmpeg command
// lines for it. Formats Resolve can't read (WebM, Ogg/Opus, animated GIF/WebP, Lottie) are
// converted; everything else is kept as it is. Main process only.

const AUDIO_CATEGORIES = new Set(['music', 'sfx']);
const ANIMATED_STILL_CATEGORIES = new Set(['gif', 'sticker']);

const OUT_EXT = { prores4444: 'mov', h264: 'mp4', wav: 'wav', 'lottie-render': 'mov' };

// {action, outExt} for a file of `ext` in `category`. `hasAlpha` is the measured
// transparency of a GIF/WebP (detectAlpha); stickers are always treated as transparent.
// Lottie is always rendered to ProRes 4444 (controller ruling R6: Resolve imports it as a
// 'Geometry' item with no FPS or frame count, and a ranged append crashed it).
function planConversion({ category, ext, hasAlpha } = {}) {
  const e = String(ext || '').replace(/^\./, '').toLowerCase();
  const plan = (action) => ({ action, outExt: action === 'keep' ? e : OUT_EXT[action] });
  if (e === 'json' || e === 'lottie') return plan('lottie-render');
  if ((e === 'gif' || e === 'webp') && ANIMATED_STILL_CATEGORIES.has(category)) {
    return plan(category === 'sticker' || hasAlpha ? 'prores4444' : 'h264');
  }
  if (e === 'opus' || e === 'oga') return plan('wav');
  if (AUDIO_CATEGORIES.has(category) && (e === 'ogg' || e === 'webm')) return plan('wav');
  if (e === 'webm' || e === 'ogv' || e === 'ogg') return plan('h264');
  return plan('keep');
}

// The H.264 encoder for the machine's encoder choice (tools.detectEncoder answers
// 'hevc_nvenc' when an NVIDIA GPU really encodes, else 'libx264').
function h264EncodeArgs(encoder) {
  if (encoder === 'hevc_nvenc' || encoder === 'h264_nvenc') return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-cq', '19'];
  return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'];
}

// ffmpeg arguments for one conversion. `fps` is the input rate of an image sequence (the
// Lottie renderer's PNG frames); without it ffmpeg reads the input's own timing. Video
// output is constant frame rate (GIF frame delays vary; Resolve wants CFR).
function buildConvertArgs(action, input, output, { fps, encoder } = {}) {
  const head = ['-hide_banner', '-nostdin', '-nostats', '-v', 'error', '-y'];
  if (fps > 0) head.push('-framerate', String(fps));
  head.push('-i', input);
  switch (action) {
    case 'prores4444':
      return [...head, '-map', '0:v:0', '-fps_mode', 'cfr',
        '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-an', output];
    case 'h264':
      return [...head, '-map', '0:v:0', '-map', '0:a:0?', '-fps_mode', 'cfr',
        // yuv420p needs even dimensions; GIFs often have odd ones.
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1',
        ...h264EncodeArgs(encoder), '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output];
    case 'wav':
      return [...head, '-map', '0:a:0', '-vn', '-c:a', 'pcm_s16le', output];
    default:
      throw new Error(`Unknown conversion: ${action}`);
  }
}

// Whether a GIF/WebP really uses transparency, measured on every frame: the alpha plane's
// lowest value (signalstats YMIN) is below 255 somewhere. A file with no alpha plane makes
// alphaextract fail, which means no transparency.
async function detectAlpha(ffmpeg, file, run, { signal } = {}) {
  const args = [
    '-hide_banner', '-nostdin', '-nostats', '-i', file,
    '-vf', 'alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YMIN',
    '-f', 'null', '-',
  ];
  const r = await run(ffmpeg, args, { signal });
  if (!r || r.code !== 0) return false;
  return parseAlphaMin(r.stderr);
}

function parseAlphaMin(stderr) {
  const re = /lavfi\.signalstats\.YMIN=(\d+(?:\.\d+)?)/g;
  let m;
  while ((m = re.exec(String(stderr || ''))) !== null) {
    if (Number(m[1]) < 255) return true;
  }
  return false;
}

// "1920x1080" of the first real video stream (not cover art) in `ffmpeg -i` stderr, or null.
function parseDimensions(stderr) {
  for (const line of String(stderr || '').split(/\r?\n/)) {
    if (!/Stream #\d+:\d+.*?: Video:/.test(line) || /attached pic/.test(line)) continue;
    const m = /,\s*(\d+)x(\d+)[\s,[]/.exec(`${line} `);
    if (m) return { width: Number(m[1]), height: Number(m[2]) };
    return null;
  }
  return null;
}

module.exports = { planConversion, buildConvertArgs, h264EncodeArgs, detectAlpha, parseAlphaMin, parseDimensions };
