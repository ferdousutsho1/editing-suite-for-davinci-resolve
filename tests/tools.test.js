'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { detectEncoder } = require('../plugin/core/tools');

const listing = { code: 0, stdout: ' V....D hevc_nvenc NVIDIA NVENC hevc\n V....D libx264 x264\n', stderr: '' };

test('detectEncoder picks hevc_nvenc when the trial encode succeeds, and memoizes per path', async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args);
    return args.includes('-encoders') ? listing : { code: 0, stdout: '', stderr: '' };
  };
  assert.equal(await detectEncoder('ff-a.exe', { run }), 'hevc_nvenc');
  const trial = calls[1];
  assert.ok(trial.includes('hevc_nvenc'));
  for (const flag of ['-preset', 'p5', '-cq', '19', '-tag:v', 'hvc1']) assert.ok(trial.includes(flag), flag);
  const n = calls.length;
  assert.equal(await detectEncoder('ff-a.exe', { run }), 'hevc_nvenc');
  assert.equal(calls.length, n, 'second call is served from the cache');
});

test('detectEncoder falls back to libx264 when the trial fails', async () => {
  const run = async (cmd, args) =>
    args.includes('-encoders') ? listing : { code: 1, stdout: '', stderr: 'no device' };
  assert.equal(await detectEncoder('ff-b.exe', { run }), 'libx264');
});

test('detectEncoder falls back to libx264 on timeout', async () => {
  const run = (cmd, args, { signal }) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('CANCELLED'))));
  assert.equal(await detectEncoder('ff-c.exe', { run, timeoutMs: 30 }), 'libx264');
});
