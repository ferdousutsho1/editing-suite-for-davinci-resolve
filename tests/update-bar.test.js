'use strict';

// plugin/ui/updates/update-bar.js in a vm context with a minimal fake DOM and a fake
// window.suite: the startup check, the install progress and outcomes, Skip, × and What's new.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'ui', 'updates', 'update-bar.js'), 'utf8');

class FakeText {
  constructor(t) { this.t = String(t); this.parentNode = null; }
  get textContent() { return this.t; }
}

class FakeEl {
  constructor(doc, tag) {
    this.doc = doc;
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.parentNode = null;
    this.className = '';
    this.disabled = false;
    this.ownText = '';
    const props = {};
    this.style = { props, setProperty(k, v) { props[k] = v; } };
    const self = this;
    this.classList = {
      toggle(c, on) {
        const s = new Set(self.className.split(' ').filter(Boolean));
        if (on) s.add(c); else s.delete(c);
        self.className = [...s].join(' ');
      },
    };
  }
  set innerHTML(_v) { throw new Error('innerHTML must not be used'); }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) {
    if (c.parentNode) c.parentNode.removeChild(c);
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  click() { (this.listeners.click || []).forEach((f) => f({})); }
  focus() { this.doc.activeElement = this; }
  set textContent(v) { this.children = []; this.ownText = String(v); }
  get textContent() { return this.ownText + this.children.map((c) => c.textContent).join(''); }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  get isConnected() { let x = this; while (x.parentNode) x = x.parentNode; return x === this.doc.body; }
  all() { return [this, ...this.children.filter((c) => c instanceof FakeEl).flatMap((c) => c.all())]; }
  // Only the selector update-bar.js uses: the first enabled button.
  querySelector() { return this.all().find((e) => e.tag === 'button' && !e.disabled) || null; }
}

function h(doc, tag, props, ...kids) {
  const el = new FakeEl(doc, tag);
  const p = props || {};
  for (const k of Object.keys(p)) {
    const v = p[k];
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'on') for (const ev of Object.keys(v)) el.addEventListener(ev, v[ev]);
    else if (v === true) el[k] = true;
    else el.setAttribute(k, v);
  }
  const add = (c) => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(add); return; }
    el.appendChild(typeof c === 'string' ? new FakeText(c) : c);
  };
  kids.forEach(add);
  return el;
}

const AVAILABLE = {
  status: 'available', current: '1.0.0', latest: '1.2.0', skipped: false,
  notes: "## What's new\n\n- <b>bold?</b> & <script>x</script>\n",
  publishedAt: '2026-12-01T09:30:00Z',
  pageUrl: 'https://github.com/o/r/releases/tag/v1.2.0',
  asset: { name: 'EditingSuite-Setup-1.2.0.exe', size: 1000 },
  sha256Url: 'https://github.com/o/r/releases/download/v1.2.0/EditingSuite-Setup-1.2.0.exe.sha256',
};

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

// Loads update-bar.js against a fake shell and suite. opts: {info, check (result or Error)}.
async function load(opts = {}) {
  const doc = { readyState: 'complete', activeElement: null, addEventListener() {}, removeEventListener() {} };
  doc.body = new FakeEl(doc, 'body');
  doc.createElement = (t) => new FakeEl(doc, t);
  doc.createTextNode = (t) => new FakeText(t);
  const slot = new FakeEl(doc, 'div');
  doc.body.appendChild(slot);
  const railBtn = new FakeEl(doc, 'button');
  doc.body.appendChild(railBtn);

  const log = { checks: [], saved: [], emitted: [], toasts: [], opened: [], installs: 0, cancels: 0 };
  let progressCb = null;
  let installRun = null;
  let cancelAnswer = { ok: true };
  const suite = {
    settings: { update: async (p) => { log.saved.push(p); return Object.assign({ saved: true }, p); } },
    updates: {
      info: async () => opts.info || { version: '1.0.0', dev: false },
      check: async (manual) => {
        log.checks.push(manual);
        const r = 'check' in opts ? opts.check : AVAILABLE;
        if (r instanceof Error) throw r;
        return r;
      },
      install: () => { log.installs++; installRun = deferred(); return installRun.promise; },
      cancel: async () => { log.cancels++; return cancelAnswer; },
      openPage: async (url) => { log.opened.push(url); return { ok: true }; },
      onProgress: (cb) => { progressCb = cb; return () => {}; },
    },
  };
  const Shell = {
    h: (...a) => h(doc, ...a),
    clear: (el) => { el.children = []; el.ownText = ''; },
    icon: () => new FakeEl(doc, 'svg'),
    barSlot: () => slot,
    focusApp: () => railBtn.focus(),
    toast: (t) => log.toasts.push(t),
    errorText: (e) => e.message,
    emit: (n, p) => log.emitted.push([n, p]),
  };
  const ctx = { window: { suite }, document: doc, Shell, setTimeout, Promise, Date, Math, String, Object, isNaN, console };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  await new Promise((r) => setTimeout(r, 5)); // start() runs on a 0 ms timer
  await flush();

  const bar = () => slot.children[0] || null;
  return {
    ctx, doc, slot, railBtn, log,
    Updates: ctx.Updates,
    bar,
    text: () => (bar() ? bar().textContent : null),
    button: (label) => (bar() ? bar().all().find((e) => e.tag === 'button'
      && (e.textContent === label || e.attrs['aria-label'] === label)) || null : null),
    progress: async (p) => { progressCb(p); await flush(); },
    finishInstall: async (res) => { installRun.resolve(res); await flush(); },
    setCancelAnswer: (a) => { cancelAnswer = a; },
  };
}

test('start: info, then the startup check; an available version shows the bar', async () => {
  const t = await load();
  assert.deepEqual(t.log.checks, [false]);
  assert.match(t.text(), /^Editing Suite 1\.2\.0 is available\./);
  for (const label of ["What's new", 'Update now', 'Skip this version', 'Hide until next time']) {
    assert.ok(t.button(label), label);
  }
});

test('start: skipped, up-to-date, skipped-check, error and a rejected check show nothing', async () => {
  for (const check of [
    { ...AVAILABLE, skipped: true },
    { status: 'up-to-date', current: '1.0.0', latest: '1.0.0' },
    { status: 'skipped-check' },
    { status: 'error', message: 'offline' },
    new Error('ipc down'),
  ]) {
    const t = await load({ check });
    assert.equal(t.bar(), null, JSON.stringify(check instanceof Error ? check.message : check));
    assert.deepEqual(t.log.toasts, []);
  }
});

test('start: a developer install never checks', async () => {
  const t = await load({ info: { version: '1.0.0', dev: true } });
  assert.deepEqual(t.log.checks, []);
  assert.equal(t.bar(), null);
});

test('Update now: download percentage, verify, install (no Cancel), then success', async () => {
  const t = await load();
  t.button('Update now').click();
  await flush();
  assert.equal(t.log.installs, 1);
  assert.match(t.text(), /^Downloading update… 0%/);
  assert.ok(t.button('Cancel'));

  await t.progress({ phase: 'download', received: 505, total: 1000 });
  assert.match(t.text(), /^Downloading update… 50%/);
  const bar = t.bar().all().find((e) => e.attrs.role === 'progressbar');
  assert.equal(bar.attrs['aria-valuenow'], '50');
  assert.equal(bar.children[0].style.props['--update-progress'], '50%');

  await t.progress({ phase: 'verify' });
  assert.match(t.text(), /^Checking the download…/);
  assert.ok(t.button('Cancel'));

  await t.progress({ phase: 'install' });
  assert.equal(t.text(), 'Installing… keep this window open. Windows will ask for permission.');
  assert.equal(t.button('Cancel'), null);

  await t.finishInstall({ ok: true, version: '1.2.0' });
  assert.match(t.text(), /^Updated to 1\.2\.0\. Close and reopen Editing Suite to use it\./);
  assert.equal(t.button('Update now'), null);
});

test('a failed install shows its message and returns to Update now', async () => {
  const t = await load();
  t.button('Update now').click();
  await flush();
  await t.progress({ phase: 'install' });
  await t.finishInstall({ ok: false, code: 'FAILED', message: "The update didn't finish. If Editing Suite doesn't open, download the installer from the Releases page." });
  assert.match(t.text(), /The update didn't finish\. If Editing Suite doesn't open, download the installer from the Releases page\./);
  assert.ok(t.button('Update now'));
  assert.ok(t.bar().all().some((e) => /update-bar-note/.test(e.className) && /is-error/.test(e.className)));
});

test('Cancel: Cancelling…, then the cancelled message and Update now again', async () => {
  const t = await load();
  t.button('Update now').click();
  await flush();
  t.button('Cancel').click();
  await flush();
  assert.equal(t.log.cancels, 1);
  assert.ok(t.button('Cancelling…').disabled);
  await t.finishInstall({ ok: false, code: 'CANCELLED', message: 'Update cancelled.' });
  assert.match(t.text(), /Update cancelled\./);
  assert.ok(t.button('Update now'));
});

test('Cancel answered TOO_LATE switches to the install state (no Cancel)', async () => {
  const t = await load();
  t.setCancelAnswer({ ok: false, code: 'TOO_LATE' });
  t.button('Update now').click();
  await flush();
  t.button('Cancel').click();
  await flush();
  assert.match(t.text(), /^Installing…/);
  assert.equal(t.button('Cancel'), null);
});

test('a refusal without a message (BUSY) still says something', async () => {
  const t = await load();
  t.button('Update now').click();
  await flush();
  await t.finishInstall({ ok: false, code: 'BUSY' });
  assert.match(t.text(), /An update is already running\./);
});

test('Skip saves updateSkippedVersion, announces the settings, hides the bar and keeps focus', async () => {
  const t = await load();
  const skip = t.button('Skip this version');
  skip.focus();
  skip.click();
  await flush();
  assert.equal(JSON.stringify(t.log.saved), JSON.stringify([{ updateSkippedVersion: '1.2.0' }]));
  assert.equal(t.log.emitted.length, 1);
  assert.equal(t.log.emitted[0][0], 'settings:changed');
  assert.equal(t.bar(), null);
  assert.equal(t.doc.activeElement, t.railBtn, 'focus goes to the active app');
});

test('× hides the bar for the session (focus to the app); Updates.show brings it back, skipped or not', async () => {
  const t = await load();
  const x = t.button('Hide until next time');
  x.focus();
  x.click();
  assert.equal(t.bar(), null);
  assert.equal(t.doc.activeElement, t.railBtn);
  t.Updates.show({ ...AVAILABLE, skipped: true });
  assert.match(t.text(), /^Editing Suite 1\.2\.0 is available\./);
  t.Updates.show({ status: 'up-to-date' });
  assert.ok(t.bar(), 'non-available results change nothing');
});

test('checkNow is a manual check', async () => {
  const t = await load({ check: { status: 'up-to-date' } });
  assert.deepEqual(await t.Updates.checkNow(), { status: 'up-to-date' });
  assert.deepEqual(t.log.checks, [false, true]);
});

test("What's new: the notes go in a <pre> as text; View on GitHub opens the page; Close removes it", async () => {
  const t = await load();
  t.button("What's new").click();
  const layer = t.doc.body.children.find((c) => /confirm-layer/.test(c.className));
  assert.ok(layer);
  const els = layer.all();
  const pre = els.find((e) => e.tag === 'pre');
  assert.equal(pre.textContent, AVAILABLE.notes.trim());
  assert.equal(pre.children.length, 0, 'one text value, no parsed markup');
  assert.equal(els.find((e) => e.tag === 'h2').textContent, "What's new in Editing Suite 1.2.0");
  els.find((e) => e.tag === 'button' && e.textContent === 'View on GitHub').click();
  await flush();
  assert.deepEqual(t.log.opened, [AVAILABLE.pageUrl]);
  els.find((e) => e.tag === 'button' && e.textContent === 'Close').click();
  assert.equal(t.doc.body.children.includes(layer), false);
});

test('Updates.install (Settings Update now): shows the bar and starts the update there', async () => {
  const t = await load({ check: { status: 'up-to-date' } });
  t.Updates.install(AVAILABLE);
  await flush();
  assert.equal(t.log.installs, 1);
  assert.match(t.text(), /^Downloading update… 0%/);
  // A second click while it runs does not start another install.
  t.Updates.install(AVAILABLE);
  await flush();
  assert.equal(t.log.installs, 1);
});

test('Updates.install ignores anything but an available result', async () => {
  const t = await load({ check: { status: 'up-to-date' } });
  t.Updates.install({ status: 'up-to-date' });
  t.Updates.install(null);
  await flush();
  assert.equal(t.log.installs, 0);
});
