'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../plugin/core/proc');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('run resolves with code, stdout and stderr, even for a non-zero exit', async () => {
  const r = await run(process.execPath, ['-e', 'console.log("out");console.error("err");process.exit(3)']);
  assert.equal(r.code, 3);
  assert.equal(r.stdout.trim(), 'out');
  assert.equal(r.stderr.trim(), 'err');
});

test('run feeds onLine whole lines, handling CRLF and partial chunks', async () => {
  const lines = [];
  const code =
    'process.stdout.write("one\\r\\ntw");setTimeout(()=>{process.stdout.write("o\\nthree")},80)';
  const r = await run(process.execPath, ['-e', code], { onLine: (l) => lines.push(l) });
  assert.equal(r.code, 0);
  assert.deepEqual(lines, ['one', 'two', 'three']);
});

test('run rejects without spawning when the signal is already aborted', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(run('definitely-not-a-real-binary', [], { signal: ac.signal }), /CANCELLED/);
});

test('cancel kills the whole process tree', async () => {
  const ac = new AbortController();
  const parent =
    'const {spawn}=require("child_process");' +
    'const c=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});' +
    'console.log(c.pid);setInterval(()=>{},1000)';
  let childPid = null;
  const pending = run(process.execPath, ['-e', parent], {
    signal: ac.signal,
    onLine: (line) => {
      if (childPid === null && /^\d+$/.test(line.trim())) {
        childPid = Number(line.trim());
        ac.abort();
      }
    },
  });
  await assert.rejects(pending, /CANCELLED/);
  assert.ok(childPid > 0, 'child pid was reported');
  const deadline = Date.now() + 2000;
  while (alive(childPid) && Date.now() < deadline) await sleep(50);
  assert.equal(alive(childPid), false, 'grandchild is gone');
});

test('a throwing onLine does not crash and run still resolves', async () => {
  const r = await run(process.execPath, ['-e', 'console.log("a");console.log("b")'], {
    onLine: () => {
      throw new Error('boom');
    },
  });
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim().split(/\r?\n/).length, 2);
});

test('onLine is not called after cancel', async () => {
  const ac = new AbortController();
  let afterAbort = 0;
  let aborted = false;
  const code = 'setInterval(()=>console.log("tick"),20)';
  const pending = run(process.execPath, ['-e', code], {
    signal: ac.signal,
    onLine: () => {
      if (aborted) afterAbort += 1;
      else {
        aborted = true;
        ac.abort();
      }
    },
  });
  await assert.rejects(pending, /CANCELLED/);
  assert.equal(afterAbort, 0);
});

test('onSpawn receives the child process right after spawn', async () => {
  let seen = null;
  const r = await run(process.execPath, ['-e', 'process.exit(0)'], {
    onSpawn: (child) => {
      seen = child;
    },
  });
  assert.equal(r.code, 0);
  assert.ok(seen && typeof seen.pid === 'number');
});

test('a throwing onSpawn does not break the run', async () => {
  const r = await run(process.execPath, ['-e', 'process.exit(0)'], {
    onSpawn: () => {
      throw new Error('boom');
    },
  });
  assert.equal(r.code, 0);
});
