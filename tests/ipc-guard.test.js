'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const { isAllowedSender, guardIpcMain } = require('../plugin/core/ipc-guard');

const UI_FILE = path.resolve('C:/Plugins/Editing Suite/ui/index.html');
const UI_URL = pathToFileURL(UI_FILE).href;
const ev = (url) => ({ senderFrame: url === undefined ? undefined : { url } });

test('isAllowedSender accepts the plugin UI file URL', () => {
  assert.equal(isAllowedSender(ev(UI_URL), UI_URL), true);
  assert.equal(isAllowedSender(ev(UI_URL + '#x'), UI_URL), true, 'a fragment does not change the document');
});

test('isAllowedSender compares Windows paths case-insensitively', { skip: process.platform !== 'win32' }, () => {
  assert.equal(isAllowedSender(ev(UI_URL.replace('Editing%20Suite', 'editing%20suite')), UI_URL), true);
});

test('isAllowedSender rejects other files, other schemes, and missing frames', () => {
  const other = pathToFileURL(path.resolve('C:/Plugins/Editing Suite/ui/preview.html')).href;
  assert.equal(isAllowedSender(ev(other), UI_URL), false);
  assert.equal(isAllowedSender(ev('https://evil.example/ui/index.html'), UI_URL), false);
  assert.equal(isAllowedSender(ev('about:blank'), UI_URL), false);
  assert.equal(isAllowedSender(ev('not a url'), UI_URL), false);
  assert.equal(isAllowedSender(ev(undefined), UI_URL), false);
  assert.equal(isAllowedSender(ev(null), UI_URL), false);
  assert.equal(isAllowedSender(null, UI_URL), false);
  assert.equal(isAllowedSender({}, UI_URL), false);
});

test('isAllowedSender fails closed without an allowed URL', () => {
  assert.equal(isAllowedSender(ev(UI_URL), undefined), false);
  assert.equal(isAllowedSender(ev(UI_URL), ''), false);
});

test('guardIpcMain wraps handle: allowed senders reach the handler, others are rejected', async () => {
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const guarded = guardIpcMain(ipcMain, UI_URL);
  let calls = 0;
  guarded.handle('x:y', (e, a, b) => { calls++; return a + b; });
  assert.equal(await handlers['x:y'](ev(UI_URL), 2, 3), 5);
  await assert.rejects(async () => handlers['x:y'](ev('https://evil.example/'), 2, 3), { message: 'Blocked IPC from an unknown sender' });
  await assert.rejects(async () => handlers['x:y'](null, 2, 3), { message: 'Blocked IPC from an unknown sender' });
  assert.equal(calls, 1);
});

test('guardIpcMain refuses to build without an allowed URL', () => {
  assert.throws(() => guardIpcMain({ handle() {} }, ''), /allowed sender URL/);
});
