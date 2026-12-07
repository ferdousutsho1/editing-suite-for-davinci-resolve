'use strict';

// Editing Suite shell: the left app rail, the settings sheet, toasts, a confirm
// dialog, a small event bus between apps, and a couple of DOM helpers shared by
// the apps. Classic script; exposes globalThis.Shell. Apps call
// Shell.registerApp(...) before DOMContentLoaded.
//
//   Shell.on(name, fn) -> off; Shell.emit(name, payload)   e.g. 'library:changed'
//   Shell.activate(appId)                                  switch apps from code
//   Shell.confirm({title, message, confirmLabel, danger}) -> Promise<boolean>
//   Shell.previewMedia(el) -> undo   plays an <audio>/<video> at the preview volume setting
//   Shell.volumeControl() -> {el, dispose}   mute button + slider for that setting
//   Shell.barSlot() -> element   a full-width strip above the app host (the update bar), once built;
//                                its height is kept in the --shell-bar-h custom property on <html>
//   Shell.focusApp()             focus the active app's rail button (e.g. after a bar closes)
//
//   registerApp({ id, name, icon, mount(el, suite) -> unmount })
//   registerSettings(fill(el, suite, {appId}) -> cleanup)   the suite's one settings sheet
//
// `icon` is a name from Shell.icon's set. The rail's gear opens the settings sheet
// (whichever app is active) and lets the registered settings fill it.
(function () {
  var SVG_NS = 'http://www.w3.org/2000/svg';

  // Builds an element. props: class, text, on:{event:fn}, booleans set as
  // properties, everything else as attributes. Children: nodes or strings
  // (strings become text nodes, never HTML).
  function h(tag, props) {
    var el = document.createElement(tag);
    var p = props || {};
    Object.keys(p).forEach(function (k) {
      var v = p[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'on') Object.keys(v).forEach(function (ev) { el.addEventListener(ev, v[ev]); });
      else if (k === 'value') el.value = v;
      else if (v === true) el[k] = true;
      else el.setAttribute(k, String(v));
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  function append(el, child) {
    if (child == null || child === false) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  // Line icons (24-unit viewBox, stroke = currentColor), from the mockup.
  var ICONS = {
    grab: [['rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }], ['path', { d: 'M12 9v6' }], ['path', { d: 'M9 12l3 3 3-3' }]],
    plus: [['path', { d: 'M12 5v14' }], ['path', { d: 'M5 12h14' }]],
    gear: [['circle', { cx: 12, cy: 12, r: 3 }], ['path', { d: 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z' }]],
    link: [['path', { d: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7' }], ['path', { d: 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7' }]],
    clipboard: [['rect', { x: 8, y: 2, width: 8, height: 4, rx: 1 }], ['path', { d: 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2' }]],
    film: [['rect', { x: 2, y: 4, width: 20, height: 16, rx: 2 }], ['path', { d: 'M7 4v16' }], ['path', { d: 'M17 4v16' }], ['path', { d: 'M2 9h5' }], ['path', { d: 'M2 15h5' }], ['path', { d: 'M17 9h5' }], ['path', { d: 'M17 15h5' }]],
    folder: [['path', { d: 'M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }]],
    external: [['path', { d: 'M14 3h7v7' }], ['path', { d: 'M10 14L21 3' }], ['path', { d: 'M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5' }]],
    x: [['path', { d: 'M6 6l12 12' }], ['path', { d: 'M18 6L6 18' }]],
    check: [['path', { d: 'M5 12l5 5 9-10' }]],
    alert: [['path', { d: 'M12 7v6' }], ['path', { d: 'M12 17h.01' }]],
    download: [['path', { d: 'M12 4v11' }], ['path', { d: 'M7 10l5 5 5-5' }], ['path', { d: 'M5 20h14' }]],
    place: [['path', { d: 'M4 12h12' }], ['path', { d: 'M12 6l6 6-6 6' }], ['path', { d: 'M20 4v16' }]],
    search: [['circle', { cx: 11, cy: 11, r: 7 }], ['path', { d: 'M20 20l-4-4' }]],
    library: [['rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 }]],
    more: [['circle', { cx: 5, cy: 12, r: 1 }], ['circle', { cx: 12, cy: 12, r: 1 }], ['circle', { cx: 19, cy: 12, r: 1 }]],
    shelf: [['path', { d: 'M3 20h18' }], ['path', { d: 'M3 12h18' }], ['rect', { x: 5, y: 4, width: 3, height: 8, rx: 0.5 }],
      ['rect', { x: 9.5, y: 5, width: 3, height: 7, rx: 0.5 }], ['path', { d: 'M15 12l2.5-7 2.6 1-2.4 6' }],
      ['rect', { x: 5, y: 14, width: 4, height: 6, rx: 0.5 }], ['rect', { x: 11, y: 15, width: 3, height: 5, rx: 0.5 }]],
    image: [['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }], ['circle', { cx: 9, cy: 10, r: 1.8 }], ['path', { d: 'M21 16l-5-5-9 9' }]],
    wave: [['path', { d: 'M3 12h2' }], ['path', { d: 'M7 8v8' }], ['path', { d: 'M11 5v14' }], ['path', { d: 'M15 9v6' }], ['path', { d: 'M19 11v2' }]],
    play: [['path', { d: 'M8 5v14l11-7z', fill: 'currentColor' }]],
    volume: [['path', { d: 'M4 9h4l5-4v14l-5-4H4z' }], ['path', { d: 'M16.5 8.5a5 5 0 0 1 0 7' }], ['path', { d: 'M19.5 5.5a9 9 0 0 1 0 13' }]],
    volumeOff: [['path', { d: 'M4 9h4l5-4v14l-5-4H4z' }], ['path', { d: 'M17 9.5l5 5' }], ['path', { d: 'M22 9.5l-5 5' }]],
    pause: [['rect', { x: 7, y: 5, width: 3.5, height: 14, rx: 1, fill: 'currentColor' }], ['rect', { x: 13.5, y: 5, width: 3.5, height: 14, rx: 1, fill: 'currentColor' }]],
  };

  function icon(name, size, strokeWidth) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    var s = String(size || 16);
    svg.setAttribute('width', s);
    svg.setAttribute('height', s);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', String(strokeWidth || 1.8));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    (ICONS[name] || []).forEach(function (spec) {
      var node = document.createElementNS(SVG_NS, spec[0]);
      Object.keys(spec[1]).forEach(function (k) { node.setAttribute(k, String(spec[1][k])); });
      svg.appendChild(node);
    });
    return svg;
  }

  // ---- Apps and rail ------------------------------------------------------

  var apps = [];
  var active = null; // {app, unmount}
  var railButtons = Object.create(null);
  var els = {};

  function registerApp(app) {
    if (!app || !app.id || typeof app.mount !== 'function') throw new Error('registerApp needs {id, name, icon, mount}');
    if (apps.some(function (a) { return a.id === app.id; })) throw new Error('App already registered: ' + app.id);
    apps.push(app);
    if (els.apps) addRailButton(app);
  }

  function addRailButton(app) {
    var btn = h('button', {
      class: 'rail-btn',
      type: 'button',
      'aria-label': app.name,
      title: app.name,
      on: { click: function () { activate(app.id); } },
    }, icon(app.icon || 'grab', 20));
    railButtons[app.id] = btn;
    els.apps.appendChild(btn);
  }

  function activate(id) {
    var app = apps.find(function (a) { return a.id === id; });
    if (!app || (active && active.app === app)) return;
    closeSettings();
    if (active && typeof active.unmount === 'function') {
      try { active.unmount(); } catch (err) { console.error('unmount failed', err); }
    }
    clear(els.host);
    Object.keys(railButtons).forEach(function (k) {
      railButtons[k].classList.toggle('is-active', k === id);
      if (k === id) railButtons[k].setAttribute('aria-current', 'page');
      else railButtons[k].removeAttribute('aria-current');
    });
    var unmount = null;
    try {
      unmount = app.mount(els.host, window.suite);
    } catch (err) {
      console.error('mount failed', err);
      toast('Could not open ' + app.name + ': ' + err.message, { kind: 'error' });
    }
    active = { app: app, unmount: unmount };
    els.gear.disabled = typeof settingsFill !== 'function';
  }

  function registerSettings(fill) {
    settingsFill = typeof fill === 'function' ? fill : null;
    if (els.gear) els.gear.disabled = !settingsFill;
  }

  // ---- Settings sheet -----------------------------------------------------

  var settingsFill = null;
  var sheetCleanup = null;
  var sheetReturnFocus = null;

  function openSettings() {
    if (typeof settingsFill !== 'function' || !els.sheetLayer || !els.sheetLayer.hidden) return;
    sheetReturnFocus = document.activeElement;
    clear(els.sheetBody);
    els.sheetLayer.hidden = false;
    els.gear.setAttribute('aria-expanded', 'true');
    try {
      sheetCleanup = settingsFill(els.sheetBody, window.suite, { appId: active ? active.app.id : null });
    } catch (err) {
      console.error('settings failed', err);
    }
    // Next frame, so the slide-in transition runs.
    requestAnimationFrame(function () { els.sheetLayer.classList.add('is-open'); });
    els.sheetClose.focus();
  }

  function closeSettings() {
    if (!els.sheetLayer || els.sheetLayer.hidden) return;
    els.sheetLayer.classList.remove('is-open');
    els.sheetLayer.hidden = true;
    els.gear.setAttribute('aria-expanded', 'false');
    if (typeof sheetCleanup === 'function') {
      try { sheetCleanup(); } catch (err) { console.error(err); }
    }
    sheetCleanup = null;
    clear(els.sheetBody);
    if (sheetReturnFocus && sheetReturnFocus.focus) sheetReturnFocus.focus();
  }

  // Keep Tab inside the open sheet (it is modal).
  function trapFocus(e) {
    if (e.key !== 'Tab' || els.sheetLayer.hidden) return;
    var f = Array.prototype.filter.call(
      els.sheet.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      function (n) { return !n.disabled && n.offsetParent !== null; },
    );
    if (!f.length) return;
    var first = f[0];
    var last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  // ---- Event bus ----------------------------------------------------------

  var listeners = Object.create(null);
  function on(name, fn) {
    (listeners[name] = listeners[name] || []).push(fn);
    return function off() { listeners[name] = (listeners[name] || []).filter(function (f) { return f !== fn; }); };
  }
  function emit(name, payload) {
    (listeners[name] || []).slice().forEach(function (fn) {
      try { fn(payload); } catch (err) { console.error(err); }
    });
  }

  // ---- Preview volume -----------------------------------------------------

  // How loud previews play in the suite's own window (the previewVolume setting, 0..1).
  // Only the <audio>/<video> elements here: nothing in Resolve changes.
  var previewVolume = 1;
  var volumeEls = new Set();
  function setPreviewVolume(v) {
    if (typeof v !== 'number' || !isFinite(v)) return;
    previewVolume = Math.min(1, Math.max(0, v));
    volumeEls.forEach(function (el) { el.volume = previewVolume; });
    volumeControls.forEach(function (c) { c.render(); });
  }
  var volumeControls = new Set();
  var lastAudible = 1;
  function savePreviewVolume() {
    var v = previewVolume;
    var s = window.suite && window.suite.settings;
    if (!s || typeof s.update !== 'function') return;
    s.update({ previewVolume: v }).then(function (saved) {
      if (saved) emit('settings:changed', saved);
    }, function (err) { console.error('Editing Suite: saving the preview volume failed', err); });
  }
  // A small speaker button (mute / unmute) and slider for the preview volume. Every one
  // on screen shows the same level; the level is saved (previewVolume) when let go.
  // Returns {el, dispose}.
  function volumeControl() {
    var btn = h('button', { class: 'icon-btn vol-mute', type: 'button' });
    var range = h('input', { class: 'vol-range', type: 'range', min: '0', max: '100', step: '1',
      'aria-label': 'Preview volume' });
    var el = h('div', { class: 'vol', title: 'Preview volume (only here, not in Resolve)' }, btn, range);
    var c = {
      render: function () {
        var pct = Math.round(previewVolume * 100);
        range.value = String(pct);
        range.setAttribute('aria-valuetext', pct + '%');
        range.style.setProperty('--vol', pct + '%');
        var muted = pct === 0;
        btn.setAttribute('aria-label', muted ? 'Unmute previews' : 'Mute previews');
        clear(btn);
        btn.appendChild(icon(muted ? 'volumeOff' : 'volume', 15));
      },
    };
    range.addEventListener('input', function () {
      setPreviewVolume(Number(range.value) / 100);
      if (previewVolume > 0) lastAudible = previewVolume;
    });
    range.addEventListener('change', savePreviewVolume);
    btn.addEventListener('click', function () {
      if (previewVolume > 0) { lastAudible = previewVolume; setPreviewVolume(0); } else setPreviewVolume(lastAudible || 1);
      savePreviewVolume();
    });
    volumeControls.add(c);
    c.render();
    return { el: el, dispose: function () { volumeControls.delete(c); } };
  }
  // Plays `el` at the preview volume, now and after every change. Returns the undo.
  function previewMedia(el) {
    el.volume = previewVolume;
    volumeEls.add(el);
    return function () { volumeEls.delete(el); };
  }
  on('settings:changed', function (s) { if (s) setPreviewVolume(s.previewVolume); });

  // ---- Confirm dialog -----------------------------------------------------

  // A modal with Cancel and a confirm button; Esc or the scrim cancels. Focus
  // starts on Cancel, stays inside, and goes back where it was.
  function confirm(opts) {
    var o = opts || {};
    return new Promise(function (resolve) {
      var back = document.activeElement;
      var cancel = h('button', { class: 'btn btn--md', type: 'button', text: o.cancelLabel || 'Cancel' });
      var ok = h('button', { class: 'btn btn--md ' + (o.danger ? 'btn--danger' : 'btn--primary'), type: 'button', text: o.confirmLabel || 'OK' });
      var titleId = 'confirm-title-' + Date.now();
      var box = h('div', { class: 'confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': titleId, 'aria-describedby': titleId + '-m' },
        h('h2', { id: titleId, class: 'confirm-title', text: o.title || 'Are you sure?' }),
        h('p', { id: titleId + '-m', class: 'confirm-message', text: String(o.message || '') }),
        h('div', { class: 'confirm-actions' }, cancel, ok));
      var layer = h('div', { class: 'confirm-layer' }, h('div', { class: 'confirm-scrim' }), box);
      function done(v) {
        document.removeEventListener('keydown', onKey, true);
        if (layer.parentNode) layer.parentNode.removeChild(layer);
        if (back && back.isConnected && back.focus) back.focus();
        resolve(v);
      }
      // Capture phase: the dialog owns the keyboard while it is open.
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); return; }
        if (e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          (document.activeElement === cancel ? ok : cancel).focus();
          return;
        }
        // Enter and Space still press the focused button (their default action).
        e.stopPropagation();
        if (!box.contains(e.target)) e.preventDefault();
      }
      cancel.addEventListener('click', function () { done(false); });
      ok.addEventListener('click', function () { done(true); });
      layer.firstChild.addEventListener('click', function () { done(false); });
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(layer);
      cancel.focus();
    });
  }

  // ---- Toasts -------------------------------------------------------------

  // toast(text, {kind: 'info'|'success'|'warn'|'error', action: {label, onClick}, timeoutMs})
  function toast(text, opts) {
    var o = opts || {};
    var kind = o.kind || 'info';
    var iconName = kind === 'success' ? 'check' : kind === 'info' ? null : 'alert';
    var timer = null;
    var node = h('div', { class: 'toast toast--' + kind, role: kind === 'error' ? 'alert' : 'status' });
    function dismiss() {
      clearTimeout(timer);
      if (!node.parentNode) return;
      node.classList.remove('is-in');
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 200);
    }
    if (iconName) node.appendChild(h('span', { class: 'toast-icon' }, icon(iconName, 15, 2.2)));
    node.appendChild(h('span', { class: 'toast-text', text: String(text) }));
    if (o.action && o.action.label) {
      node.appendChild(h('button', {
        class: 'toast-action',
        type: 'button',
        text: o.action.label,
        on: { click: function () { dismiss(); o.action.onClick(); } },
      }));
    }
    node.appendChild(h('button', {
      class: 'toast-close',
      type: 'button',
      'aria-label': 'Dismiss',
      on: { click: dismiss },
    }, icon('x', 13, 2)));
    els.toasts.appendChild(node);
    while (els.toasts.children.length > 3) els.toasts.removeChild(els.toasts.firstChild);
    requestAnimationFrame(function () { node.classList.add('is-in'); });
    var ms = o.timeoutMs != null ? o.timeoutMs : (o.action || kind === 'error' ? 9000 : 5000);
    // Pause the timeout while the pointer or focus is on the toast.
    function arm() { clearTimeout(timer); if (ms > 0) timer = setTimeout(dismiss, ms); }
    node.addEventListener('mouseenter', function () { clearTimeout(timer); });
    node.addEventListener('mouseleave', arm);
    node.addEventListener('focusin', function () { clearTimeout(timer); });
    node.addEventListener('focusout', arm);
    arm();
    return dismiss;
  }

  // ---- Boot ---------------------------------------------------------------

  function build() {
    els.apps = h('div', { class: 'rail-apps' });
    els.gear = h('button', {
      class: 'rail-btn rail-gear',
      type: 'button',
      'aria-label': 'Settings',
      title: 'Settings',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      on: { click: openSettings },
    }, icon('gear', 19));
    var rail = h('nav', { class: 'rail', 'aria-label': 'Suite apps' },
      h('div', { class: 'rail-logo', 'aria-hidden': 'true', text: 'ES' }),
      els.apps,
      h('div', { class: 'rail-more', 'aria-hidden': 'true', title: 'More apps coming' }, icon('plus', 16)),
      h('div', { class: 'rail-spacer' }),
      els.gear,
    );
    els.host = h('main', { class: 'app-host', id: 'app-host' });

    els.sheetClose = h('button', {
      class: 'icon-btn',
      type: 'button',
      'aria-label': 'Close settings',
      on: { click: closeSettings },
    }, icon('x', 15, 2));
    els.sheetBody = h('div', { class: 'sheet-body' });
    els.sheet = h('aside', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sheet-title' },
      h('div', { class: 'sheet-head' }, h('h1', { id: 'sheet-title', class: 'sheet-title', text: 'Settings' }), els.sheetClose),
      els.sheetBody,
    );
    els.sheetLayer = h('div', { class: 'sheet-layer', hidden: true },
      h('div', { class: 'sheet-scrim', on: { click: closeSettings } }),
      els.sheet,
    );
    // On document, so Escape works even when focus fell to <body> (e.g. a
    // button inside the sheet became disabled while focused).
    document.addEventListener('keydown', function (e) {
      if (els.sheetLayer.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); closeSettings(); return; }
      if (e.key === 'Tab' && !els.sheet.contains(document.activeElement)) { e.preventDefault(); els.sheetClose.focus(); return; }
      trapFocus(e);
    });
    els.toasts = h('div', { class: 'toasts', 'aria-live': 'polite' });

    // A slot above the app host for shell-wide bars (updates/update-bar.js fills it).
    els.bar = h('div', { class: 'shell-bar' });
    // Fixed overlays (the Library drawer) start below the bar: --shell-bar-h follows its height.
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(function () {
        document.documentElement.style.setProperty('--shell-bar-h', els.bar.offsetHeight + 'px');
      }).observe(els.bar);
    }
    var root = h('div', { class: 'shell' }, rail, h('div', { class: 'shell-main' }, els.bar, els.host));
    document.body.appendChild(root);
    document.body.appendChild(els.sheetLayer);
    document.body.appendChild(els.toasts);
    apps.forEach(addRailButton);
  }

  function start() {
    build();
    if (!window.suite) {
      els.host.appendChild(h('p', { class: 'shell-error', text: 'The Editing Suite bridge is not available.' }));
      return;
    }
    Promise.resolve(window.suite.settings && window.suite.settings.get()).then(function (s) {
      if (s) setPreviewVolume(s.previewVolume);
    }, function () { /* full volume, as before */ });
    if (apps.length) activate(apps[0].id);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else setTimeout(start, 0);

  // A link or file dropped anywhere (main view, setup card, settings sheet)
  // must never navigate the window. Apps that accept drops (Clip Grabber's
  // main view) add their own document listeners and set dropEffect to 'copy'.
  document.addEventListener('dragover', function (e) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
  });
  document.addEventListener('drop', function (e) { e.preventDefault(); });

  // ipcRenderer.invoke wraps main-process errors as
  // "Error invoking remote method 'x': Error: message"; keep the message.
  function errorText(err) {
    var m = err && err.message != null ? String(err.message) : String(err);
    return m.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(?:[A-Za-z]*Error):\s*/, '');
  }

  globalThis.Shell = {
    registerApp: registerApp,
    registerSettings: registerSettings,
    toast: toast,
    errorText: errorText,
    openSettings: openSettings,
    closeSettings: closeSettings,
    activate: activate,
    on: on,
    emit: emit,
    previewMedia: previewMedia,
    volumeControl: volumeControl,
    barSlot: function () { return els.bar || null; },
    focusApp: function () {
      var btn = active && railButtons[active.app.id];
      if (btn) btn.focus();
      else if (els.gear) els.gear.focus();
    },
    setPreviewVolume: setPreviewVolume,
    get previewVolume() { return previewVolume; },
    confirm: confirm,
    h: h,
    clear: clear,
    icon: icon,
  };
})();
