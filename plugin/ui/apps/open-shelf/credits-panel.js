'use strict';

// The Credits panel, from the approved OpenShelf-Credits mockup: every credit line in
// this project's credits.txt (openshelf:credits), and Copy all. Copying goes through
// navigator.clipboard.writeText, which main allows for the UI page only
// (the clipboard-sanitized-write permission).
//
// OS.openCredits(suite, opts) -> close()   opts: {projectName, onClose()}
(function () {
  var Shell = globalThis.Shell;
  var OS = (globalThis.OpenShelf = globalThis.OpenShelf || {});
  var h = Shell.h;
  var EOL = '\r\n';

  function openCredits(suite, opts) {
    var o = opts || {};
    var back = document.activeElement;
    var closed = false;
    var lines = [];

    var title = h('h2', { id: 'os-cr-h', class: 'os-cr-title', text: o.projectName ? 'Credits · ' + o.projectName : 'Credits' });
    var closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close credits' }, Shell.icon('x', 15, 2));
    var list = h('ol', { class: 'os-cr-list', 'aria-busy': 'true' });
    var empty = h('p', { class: 'os-cr-empty', hidden: true });
    var copy = h('button', { class: 'btn btn--primary os-cr-copy', type: 'button', text: 'Copy all', disabled: true });
    var panel = h('aside', { class: 'os-cr', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'os-cr-h' },
      h('div', { class: 'os-cr-head' }, title, closeBtn),
      h('p', { class: 'os-cr-intro' },
        'Everything you placed in this project that asks for credit. Paste it into the video description or an end card. Also saved as ',
        h('span', { class: 'os-cr-file', text: 'credits.txt' }), ' in the project’s folder.'),
      list, empty, h('div', { class: 'grow' }), h('div', { class: 'os-cr-actions' }, copy));
    var layer = h('div', { class: 'os-cr-layer' }, h('div', { class: 'os-cr-scrim' }), panel);

    function close() {
      if (closed) return;
      closed = true;
      layer.remove();
      if (back && back.isConnected && back.focus) back.focus();
      if (o.onClose) o.onClose();
    }

    function render() {
      Shell.clear(list);
      list.setAttribute('aria-busy', 'false');
      lines.forEach(function (line) {
        list.appendChild(h('li', { class: 'os-cr-item' }, h('span', { class: 'os-cr-line', text: line })));
      });
      copy.disabled = !lines.length;
    }

    copy.addEventListener('click', function () {
      var text = lines.join(EOL) + EOL;
      var done = function () { Shell.toast('Copied ' + lines.length + (lines.length === 1 ? ' credit line' : ' credit lines'), { kind: 'success' }); };
      if (!navigator.clipboard || !navigator.clipboard.writeText) { Shell.toast('Select the lines and copy them.', { kind: 'info' }); return; }
      navigator.clipboard.writeText(text).then(done, function () { Shell.toast('Select the lines and copy them.', { kind: 'info' }); });
    });
    closeBtn.addEventListener('click', close);
    layer.firstChild.addEventListener('click', close);
    panel.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      var focusable = [closeBtn].concat(copy.disabled ? [] : [copy]);
      var i = focusable.indexOf(document.activeElement);
      e.preventDefault();
      focusable[(i + (e.shiftKey ? -1 : 1) + focusable.length) % focusable.length].focus();
    });

    suite.shelf.credits().then(function (r) {
      if (closed) return;
      if (!r || r.baseDir == null) {
        empty.textContent = 'Open a project in Resolve to see its credits.';
        empty.hidden = false;
        list.setAttribute('aria-busy', 'false');
        return;
      }
      lines = Array.isArray(r.lines) ? r.lines.filter(function (l) { return typeof l === 'string' && l.trim(); }) : [];
      render();
      if (!lines.length) {
        empty.textContent = 'Nothing placed in this project needs credit yet.';
        empty.hidden = false;
      }
    }, function (err) {
      if (closed) return;
      list.setAttribute('aria-busy', 'false');
      empty.textContent = "Couldn't read credits.txt: " + Shell.errorText(err);
      empty.hidden = false;
    });

    document.body.appendChild(layer);
    closeBtn.focus();
    return close;
  }

  OS.openCredits = openCredits;
})();
