'use strict';

// Settings › Sources (approved Settings-Sources mockup): each Open Shelf source with its
// on/off switch and status; key fields for the sources that take keys (password inputs,
// never filled in: a saved key only shows as "Key saved"), Save, Test (secrets:test) and
// Get a free key (opened by openshelf:openLink: no URLs here); Freesound's Log in / Log
// out. Browse-only sites are named at the bottom. Any change emits Shell
// 'sources:changed' so Open Shelf reads its sources again.
// SuiteSettings.panels.sources(el, suite, ctx) -> cleanup; ctx from settings-sheet.js.
(function () {
  var Shell = globalThis.Shell;
  var S = globalThis.SuiteSettingsLogic;
  var L = globalThis.OpenShelfLogic;
  var SS = (globalThis.SuiteSettings = globalThis.SuiteSettings || { panels: {} });
  var h = Shell.h;

  SS.panels.sources = function (el, suite, ctx) {
    var disposed = false;
    var sources = [];
    var tested = {}; // sourceId -> the last secrets:test answer
    var busy = {}; // sourceId -> true while a key call runs
    var list = h('div', { class: 'set-sources', 'aria-busy': 'true' },
      h('p', { class: 'hint', text: 'Loading sources…' }));
    var foot = h('p', { class: 'hint' });
    el.appendChild(h('p', { class: 'set-intro', text: 'Keys are free and stay on this computer, encrypted. Open Shelf never shows them again after saving.' }));
    el.appendChild(list);
    el.appendChild(foot);

    function load() {
      return suite.shelf.sources().then(function (s) {
        if (disposed) return;
        sources = Array.isArray(s) ? s : [];
        render();
      }, function (err) {
        if (disposed) return;
        Shell.clear(list);
        list.appendChild(h('p', { class: 'field-error', role: 'alert', text: "Couldn't read the sources: " + Shell.errorText(err) }));
      });
    }
    function changed() {
      Shell.emit('sources:changed');
      return load();
    }

    function pill(status) {
      return h('span', { class: 'set-pill set-pill--' + status.tone, text: status.text });
    }

    function onSwitch(s, box) {
      var enabled = box.checked;
      ctx.update(function (st) {
        var next = {};
        Object.keys(st.sources || {}).forEach(function (k) { next[k] = st.sources[k]; });
        next[s.id] = { enabled: enabled };
        return { sources: next };
      }, 'the source').then(changed, function (err) {
        box.checked = !enabled;
        Shell.toast("Couldn't switch " + s.name + (enabled ? ' on: ' : ' off: ') + Shell.errorText(err), { kind: 'error' });
      });
    }

    function keyLine(s, field, isLast) {
      var id = 'set-key-' + s.id + '-' + field;
      var input = h('input', { id: id, class: 'field set-key', type: 'password', autocomplete: 'off', spellcheck: 'false',
        maxlength: '500', placeholder: S.keyPlaceholder(s, field) });
      var saveBtn = h('button', { id: id + '-save', class: 'btn btn--sm', type: 'button', text: 'Save' });
      function saveKey() {
        var value = input.value.trim();
        if (!value || busy[s.id]) { if (!value) input.focus(); return; }
        busy[s.id] = true;
        saveBtn.disabled = true;
        suite.secrets.set({ sourceId: s.id, field: field, value: value }).then(function () {
          busy[s.id] = false;
          input.value = '';
          delete tested[s.id];
          Shell.toast(s.name + ': ' + S.keyFieldLabel(field) + ' saved', { kind: 'success', timeoutMs: 3000 });
          return changed();
        }, function (err) {
          busy[s.id] = false;
          saveBtn.disabled = false;
          Shell.toast("Couldn't save the key: " + Shell.errorText(err), { kind: 'error' });
        });
      }
      saveBtn.addEventListener('click', saveKey);
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); saveKey(); } });
      var parts = [h('label', { for: id, class: 'visually-hidden', text: s.name + ' ' + S.keyFieldLabel(field) }), input, saveBtn];
      if (isLast) {
        var test = h('button', { id: 'set-test-' + s.id, class: 'btn btn--sm', type: 'button', text: 'Test' });
        test.addEventListener('click', function () {
          test.disabled = true;
          test.textContent = 'Testing…';
          suite.secrets.test(s.id).then(function (r) {
            if (disposed) return;
            tested[s.id] = { ok: !!(r && r.ok), message: r && r.message };
            render();
          }, function (err) {
            if (disposed) return;
            tested[s.id] = { ok: false, message: Shell.errorText(err) };
            render();
          });
        });
        parts.push(test);
        if (s.keyUrl) {
          var get = h('button', { class: 'link-btn set-getkey', type: 'button', text: 'Get a free key', title: 'Opens ' + s.name + '’s key page in your browser' });
          get.addEventListener('click', function () {
            suite.shelf.openLink({ link: 'key', sourceId: s.id }).catch(function (err) {
              Shell.toast("Couldn't open the page: " + Shell.errorText(err), { kind: 'error' });
            });
          });
          parts.push(get);
        }
      }
      return h('div', { class: 'set-key-line' }, parts);
    }

    function loginLine(s) {
      var btn = h('button', { id: 'set-login-' + s.id, class: 'btn btn--sm', type: 'button', text: s.loggedIn ? 'Log out' : 'Log in to Freesound' });
      btn.addEventListener('click', function () {
        btn.disabled = true;
        var call = s.loggedIn ? suite.freesound.logout() : suite.freesound.login();
        call.then(function () { if (!disposed) changed(); }, function (err) {
          if (disposed) return;
          btn.disabled = false;
          Shell.toast(Shell.errorText(err), { kind: 'error' });
        });
      });
      return h('div', { class: 'set-login' },
        h('span', { class: 'set-login-text', text: s.loggedIn ? 'Logged in: full-quality originals can be downloaded.'
          : 'Log in once to download full-quality originals. Without it you get the MP3 preview.' }), btn);
    }

    function row(s, keyed) {
      var boxId = 'set-src-' + s.id;
      var box = h('input', { id: boxId, type: 'checkbox', class: 'check' });
      box.checked = s.enabled !== false;
      box.addEventListener('change', function () { onSwitch(s, box); });
      var status = S.keyStatus(s, tested[s.id]);
      var head = h('div', { class: 'set-src-head' },
        h('span', { class: 'set-src-name', text: s.name }),
        h('span', { class: 'set-src-cats', text: S.categoryText(s.categories) }),
        h('span', { role: 'status' }, pill(status)),
        h('label', { class: 'set-src-on', for: boxId }, box, h('span', { text: 'On' }),
          h('span', { class: 'visually-hidden', text: ' — ' + s.name })));
      var children = [head];
      if (keyed) {
        var fields = s.keyFields || [];
        fields.forEach(function (f, i) { children.push(keyLine(s, f, i === fields.length - 1)); });
      }
      if (s.id === 'freesound') children.push(loginLine(s));
      return h('div', { class: 'set-src' + (keyed ? '' : ' set-src--plain') }, children);
    }

    function render() {
      // Keep focus on the same control when a row is rebuilt (after Test, Save or a switch).
      var a = document.activeElement;
      var focusId = a && list.contains(a) && a.id ? a.id : null;
      var g = S.sourceGroups(sources);
      Shell.clear(list);
      list.setAttribute('aria-busy', 'false');
      g.keyed.forEach(function (s) { list.appendChild(row(s, true)); });
      g.open.forEach(function (s) { list.appendChild(row(s, false)); });
      var browse = g.browseOnly.map(function (s) { return s.name; });
      (L ? L.BROWSE_SITES : []).forEach(function (site) { if (browse.indexOf(site[1]) === -1 && !g.browseOnly.some(function (s) { return s.id === site[0]; })) browse.push(site[1]); });
      foot.textContent = browse.length ? 'Browse-only (open them from Browse sites in Open Shelf): ' + browse.join(', ') + '.' : '';
      if (focusId) { var f = document.getElementById(focusId); if (f) f.focus(); }
    }

    load();
    return function () { disposed = true; };
  };
})();
