'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBridge } = require('../plugin/core/resolve-bridge');

function fakeResolve({ project = true, timeline = true } = {}) {
  const tl = {
    GetUniqueId: async () => 'tl-1',
    GetName: async () => 'Timeline 1',
    GetStartFrame: async () => 108000,
    GetSetting: async (k) => (k === 'timelineFrameRate' ? '29.97' : ''),
  };
  const proj = {
    GetName: async () => 'Editing Suite',
    GetSetting: async (k) => (k === 'projectMediaLocation' ? 'D:/Media' : ''),
    GetCurrentTimeline: async () => (timeline ? tl : null),
  };
  return {
    GetProjectManager: async () => ({ GetCurrentProject: async () => (project ? proj : null) }),
  };
}

test('getContext returns disconnected when Resolve is unreachable', async () => {
  const ctx = await createBridge(async () => null).getContext();
  assert.deepEqual(ctx, { connected: false, projectName: null, projectMediaLocation: null, timeline: null });
});

test('getContext returns disconnected when getResolve throws', async () => {
  const ctx = await createBridge(async () => { throw new Error('boom'); }).getContext();
  assert.equal(ctx.connected, false);
});

test('getContext returns project and timeline info', async () => {
  const ctx = await createBridge(async () => fakeResolve()).getContext();
  assert.deepEqual(ctx, {
    connected: true,
    projectName: 'Editing Suite',
    projectMediaLocation: 'D:/Media',
    timeline: { id: 'tl-1', name: 'Timeline 1', fps: 29.97, startFrame: 108000, marks: null, plannedTrack: null },
  });
});

test('getContext handles no current timeline', async () => {
  const ctx = await createBridge(async () => fakeResolve({ timeline: false })).getContext();
  assert.equal(ctx.connected, true);
  assert.equal(ctx.timeline, null);
});
