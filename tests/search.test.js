'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildSearchTarget,
  buildSearchArgs,
  parseSearchResults,
  filterByDuration,
  search,
} = require('../plugin/apps/clip-grabber/search');

const TOOLS = { ytdlp: 'yt-dlp.exe', node: 'C:\\node.exe', ffmpeg: 'C:\\ff\\ffmpeg.exe' };

const FIXTURE = {
  entries: [
    {
      id: 'aaaaaaaaaaa', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'First',
      channel: 'Chan A', duration: 125, view_count: 1000,
      thumbnails: [
        { url: 'https://i.ytimg.com/small.jpg', width: 100, height: 50 },
        { url: 'https://i.ytimg.com/big.jpg', width: 800, height: 450 },
        { url: '//bad.example/huge.jpg', width: 4000, height: 3000 },
      ],
    },
    { title: 'No id', channel: 'X', duration: 10 },
    {
      id: 'bbbbbbbbbbb', url: 'https://www.youtube.com/shorts/bbbbbbbbbbb', title: 'Second',
      uploader: 'Uploader B', duration: null, view_count: null, thumbnails: [],
    },
    { id: 'bbbbbbbbbbb', url: 'https://www.youtube.com/shorts/bbbbbbbbbbb', title: 'Dup short', duration: 30 },
  ],
};

test('buildSearchTarget: plain search uses ytsearch<count>', () => {
  assert.equal(buildSearchTarget('  lofi beats ', { count: 40 }), 'ytsearch40:lofi beats');
  assert.equal(buildSearchTarget('x'), 'ytsearch20:x');
});

test('buildSearchTarget: CC search uses the results URL with the CC filter', () => {
  assert.equal(
    buildSearchTarget('a b&c', { cc: true }),
    'https://www.youtube.com/results?search_query=a%20b%26c&sp=EgIwAQ%3D%3D',
  );
});

test('buildSearchTarget: empty query throws EMPTY_QUERY', () => {
  assert.throws(() => buildSearchTarget('   '), { message: 'EMPTY_QUERY' });
  assert.throws(() => buildSearchTarget(undefined), { message: 'EMPTY_QUERY' });
});

test('buildSearchArgs: flat playlist JSON with common args', () => {
  const args = buildSearchArgs('ytsearch20:x', { count: 20, tools: TOOLS });
  for (const a of ['--flat-playlist', '-J', '--ignore-config']) assert.ok(args.includes(a), a);
  assert.ok(!args.includes('--playlist-end'));
  assert.equal(args[args.length - 1], 'ytsearch20:x');
  assert.ok(args.includes('--js-runtimes'));
});

test('buildSearchArgs: CC URL gets --playlist-end', () => {
  const url = 'https://www.youtube.com/results?search_query=x&sp=EgIwAQ%3D%3D';
  const args = buildSearchArgs(url, { count: 40, tools: TOOLS });
  const i = args.indexOf('--playlist-end');
  assert.ok(i >= 0);
  assert.equal(args[i + 1], '40');
  assert.equal(args[args.length - 1], url);
});

test('parseSearchResults: maps fields, drops id-less and shorts duplicates', () => {
  const out = parseSearchResults(FIXTURE);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    videoId: 'aaaaaaaaaaa',
    url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
    title: 'First',
    channel: 'Chan A',
    duration: 125,
    thumbnail: 'https://i.ytimg.com/big.jpg',
    views: 1000,
  });
  assert.equal(out[1].videoId, 'bbbbbbbbbbb');
  assert.equal(out[1].channel, 'Uploader B');
  assert.equal(out[1].duration, null);
  assert.equal(out[1].views, null);
  assert.equal(out[1].thumbnail, 'https://i.ytimg.com/vi/bbbbbbbbbbb/hqdefault.jpg');
});

test('parseSearchResults: tolerates missing entries', () => {
  assert.deepEqual(parseSearchResults({}), []);
  assert.deepEqual(parseSearchResults(null), []);
});

test('filterByDuration boundaries', () => {
  const mk = (d) => ({ duration: d });
  const rs = [mk(239), mk(240), mk(1200), mk(1201), mk(null)];
  const d = (f) => filterByDuration(rs, f).map((r) => r.duration);
  assert.deepEqual(d('short'), [239]);
  assert.deepEqual(d('medium'), [240, 1200]);
  assert.deepEqual(d('long'), [1201]);
  assert.deepEqual(d('any'), [239, 240, 1200, 1201, null]);
  assert.deepEqual(d(undefined), [239, 240, 1200, 1201, null]);
});

function entries(n) {
  return {
    entries: Array.from({ length: n }, (_, i) => {
      const id = String(i).padStart(11, 'v');
      return { id, url: `https://www.youtube.com/watch?v=${id}`, title: `T${i + 1}`, duration: 60 };
    }),
  };
}

test('search page 2 asks for 40 and returns results 21-40', async () => {
  let seen;
  const run = async (cmd, args) => {
    seen = { cmd, args };
    return { code: 0, stdout: JSON.stringify(entries(40)), stderr: '' };
  };
  const r = await search({ query: 'cats', cc: false, page: 2 }, TOOLS, { run });
  assert.equal(seen.cmd, 'yt-dlp.exe');
  assert.equal(seen.args[seen.args.length - 1], 'ytsearch40:cats');
  assert.equal(r.results.length, 20);
  assert.equal(r.results[0].title, 'T21');
  assert.equal(r.results[19].title, 'T40');
  assert.equal(r.hasMore, true);
});

test('search CC page 2 uses --playlist-end 40', async () => {
  let args;
  const run = async (c, a) => { args = a; return { code: 0, stdout: JSON.stringify(entries(25)), stderr: '' }; };
  const r = await search({ query: 'cats', cc: true, page: 2 }, TOOLS, { run });
  assert.equal(args[args.indexOf('--playlist-end') + 1], '40');
  assert.equal(r.results.length, 5);
  assert.equal(r.hasMore, false);
});

test('search defaults to page 1', async () => {
  const run = async () => ({ code: 0, stdout: JSON.stringify(entries(20)), stderr: '' });
  const r = await search({ query: 'cats' }, TOOLS, { run });
  assert.equal(r.results.length, 20);
  assert.equal(r.hasMore, true);
});

test('search rejects a non-zero exit with the friendly error', async () => {
  const run = async () => ({ code: 1, stdout: '', stderr: 'ERROR: Video unavailable' });
  await assert.rejects(search({ query: 'x', page: 1 }, TOOLS, { run }), { message: 'This video is unavailable.' });
});

test('search rejects on unreadable JSON and on an empty query', async () => {
  const run = async () => ({ code: 0, stdout: 'nope', stderr: '' });
  await assert.rejects(search({ query: 'x' }, TOOLS, { run }), /could not be read/);
  await assert.rejects(search({ query: ' ' }, TOOLS, { run }), { message: 'EMPTY_QUERY' });
});

test('search times out and aborts the run', async () => {
  const run = (cmd, args, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('CANCELLED')));
  });
  await assert.rejects(
    search({ query: 'x' }, TOOLS, { run, timeoutMs: 20 }),
    /took too long/,
  );
});

test('search propagates caller abort as-is', async () => {
  const ac = new AbortController();
  const run = (cmd, args, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('CANCELLED')));
  });
  const p = search({ query: 'x' }, TOOLS, { run, signal: ac.signal });
  ac.abort();
  await assert.rejects(p, { message: 'CANCELLED' });
});
