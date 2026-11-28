'use strict';

// The Library's detail drawer (the mockup's right-hand panel): thumbnail,
// title, details, the tag editor (saved through actions.saveTags), Open in
// player (Download again when the file is missing), Reveal file and Delete.
// Esc or × closes it.
//
// LibraryApp.createDrawer(actions) -> {el, show(entry, {focusTags}), update(entry), hide(focusBack), dispose}
//   actions: {openInPlayer, reveal, downloadAgain, remove, saveTags(entry, tags) -> Promise<tags>, onClose()}
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var LIB = (globalThis.LibraryApp = globalThis.LibraryApp || {});
  var h = Shell.h;

  function createDrawer(actions) {
    var entry = null;
    var tagsKey = null;

    var close = h('button', { class: 'icon-btn lib-drawer-close', type: 'button', 'aria-label': 'Close details' }, Shell.icon('x', 15, 2));
    var thumbSlot = h('div', { class: 'lib-drawer-thumb-slot' });
    var title = h('h2', { class: 'lib-drawer-title', id: 'lib-drawer-title' });
    var meta = h('p', { class: 'lib-drawer-meta' });
    var missing = h('p', { class: 'lib-drawer-missing', role: 'status', hidden: true,
      text: 'The file is no longer on disk. Download it again to use it.' });
    var tags = CG.createTagEditor({
      id: 'lib-tags',
      label: 'Tags',
      placeholder: 'Add tag…',
      save: function (next) {
        var e = entry;
        return actions.saveTags(e, next).then(function (stored) {
          if (entry === e) { entry.tags = stored; tagsKey = JSON.stringify(stored); }
          return stored;
        });
      },
    });
    var primary = h('button', { class: 'btn btn--primary lib-drawer-primary', type: 'button' });
    var revealBtn = h('button', { class: 'btn btn--md', type: 'button', text: 'Reveal file' });
    var deleteBtn = h('button', { class: 'btn btn--md lib-drawer-delete', type: 'button', text: 'Delete…' });
    var el = h('aside', { class: 'lib-drawer', 'aria-labelledby': 'lib-drawer-title', hidden: true },
      close, thumbSlot, title, meta, missing, tags.el, h('div', { class: 'grow' }), primary,
      h('div', { class: 'lib-drawer-row' }, revealBtn, deleteBtn));

    function fill(e) {
      Shell.clear(thumbSlot);
      var t = LIB.thumbEl(e, 'lib-drawer-thumb' + (e.missing ? ' is-missing' : ''));
      if (e.missing) t.appendChild(h('span', { class: 'lib-missing', text: 'Missing' }));
      thumbSlot.appendChild(t);
      title.textContent = e.title || 'Untitled video';
      var added = F.addedDate(e.addedAt);
      meta.textContent = [e.channel, F.libraryMeta(e), e.height ? e.height + 'p' : null, added ? 'downloaded ' + added : null]
        .filter(Boolean).join(' · ');
      missing.hidden = !e.missing;
      primary.textContent = e.missing ? 'Download again' : 'Open in player';
      var key = JSON.stringify(e.tags || []);
      if (key !== tagsKey) { tagsKey = key; tags.set(e.tags || []); }
    }

    function show(e, how) {
      var other = !entry || entry.id !== e.id;
      entry = e;
      if (other) tagsKey = null;
      fill(e);
      el.hidden = false;
      if (how && how.focusTags) tags.focus();
    }

    function hide(focusBack) {
      if (el.hidden) return;
      el.hidden = true;
      entry = null;
      tagsKey = null;
      if (focusBack !== false && actions.onClose) actions.onClose();
    }

    close.addEventListener('click', function () { hide(); });
    el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); hide(); }
    });
    primary.addEventListener('click', function () {
      if (!entry) return;
      if (entry.missing) actions.downloadAgain(entry); else actions.openInPlayer(entry);
    });
    revealBtn.addEventListener('click', function () { if (entry) actions.reveal(entry); });
    deleteBtn.addEventListener('click', function () { if (entry) actions.remove(entry); });

    return {
      el: el,
      show: show,
      update: function (e) { if (entry && e && e.id === entry.id) { entry = e; fill(e); } },
      hide: hide,
      dispose: function () { tags.dispose(); },
    };
  }

  LIB.createDrawer = createDrawer;
})();
