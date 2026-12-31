'use strict';

// The Library's detail drawer (the mockup's right-hand panel): thumbnail,
// title, details, the licence block (badge, licence name, credit line and "Read the
// licence"), the tag editor (saved through actions.saveTags), Open in player (Download
// again when a Clip Grabber file is missing), Reveal file and Delete. Esc or × closes it.
//
// LibraryApp.createDrawer(actions) -> {el, show(entry, {focusTags}), update(entry), hide(focusBack), dispose}
//   actions: {openInPlayer, reveal, downloadAgain, remove, saveTags(entry, tags) -> Promise<tags>,
//     openLicence(entry), onClose()}
(function () {
  var Shell = globalThis.Shell;
  var F = globalThis.ClipGrabberFormat;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var LIB = (globalThis.LibraryApp = globalThis.LibraryApp || {});
  var h = Shell.h;
  var LICENCE_TEXT = {
    free: 'Free to use, including commercially. No credit needed.',
    credit: 'Free to use when you credit the creator. The credit line goes into credits.txt when you place it.',
    nc: 'Only for non-commercial work, or with limits. A red marker goes on the timeline when you place it.',
    unknown: 'No licence was recorded for this clip (Clip Grabber doesn’t keep one). Check the source before using it commercially.',
  };

  function createDrawer(actions) {
    var entry = null;

    var close = h('button', { class: 'icon-btn lib-drawer-close', type: 'button', 'aria-label': 'Close details' }, Shell.icon('x', 15, 2));
    var thumbSlot = h('div', { class: 'lib-drawer-thumb-slot' });
    var title = h('h2', { class: 'lib-drawer-title', id: 'lib-drawer-title' });
    var meta = h('p', { class: 'lib-drawer-meta' });
    var music = h('p', { class: 'lib-drawer-meta', hidden: true });
    var missing = h('p', { class: 'lib-drawer-missing', role: 'status', hidden: true });
    var licenceSlot = h('div', { class: 'lib-drawer-licence' });
    var tags = CG.createTagEditor({
      id: 'lib-tags',
      label: 'Tags',
      placeholder: 'Add tag…',
      save: function (next) {
        var e = entry;
        return actions.saveTags(e, next).then(function (stored) {
          if (entry === e) entry.tags = stored;
          return stored;
        });
      },
    });
    var primary = h('button', { class: 'btn btn--primary lib-drawer-primary', type: 'button' });
    var revealBtn = h('button', { class: 'btn btn--md', type: 'button', text: 'Reveal file' });
    var deleteBtn = h('button', { class: 'btn btn--md lib-drawer-delete', type: 'button', text: 'Delete…' });
    var el = h('aside', { class: 'lib-drawer', 'aria-labelledby': 'lib-drawer-title', hidden: true },
      close, thumbSlot, title, meta, music, missing, licenceSlot, tags.el, h('div', { class: 'grow' }), primary,
      h('div', { class: 'lib-drawer-row' }, revealBtn, deleteBtn));

    // other: a different clip than the one shown (its tags replace the editor's, even if equal).
    function fill(e, other) {
      Shell.clear(thumbSlot);
      var t = LIB.thumbEl(e, 'lib-drawer-thumb' + (e.missing ? ' is-missing' : ''));
      if (e.missing) t.appendChild(h('span', { class: 'lib-missing', text: 'Missing' }));
      thumbSlot.appendChild(t);
      title.textContent = e.title || 'Untitled video';
      var added = F.addedDate(e.addedAt);
      var shelf = LIB.isShelf(e);
      meta.textContent = [F.libraryTypeLabel(e.kind), e.channel || e.creator, F.libraryMeta(e), e.height && !shelf ? e.height + 'p' : null,
        added ? (shelf ? 'saved ' : 'downloaded ') + added : null].filter(Boolean).join(' · ');
      music.textContent = F.musicDetail(e);
      music.hidden = !music.textContent;
      missing.hidden = !e.missing;
      missing.textContent = shelf ? 'The file is no longer on disk. Find it again in Open Shelf to use it.'
        : 'The file is no longer on disk. Download it again to use it.';
      primary.textContent = e.missing ? 'Download again' : 'Open in player';
      // A missing Open Shelf file can't be fetched again from here (it has no result to go back to).
      primary.hidden = !!(e.missing && shelf);
      Shell.clear(licenceSlot);
      licenceSlot.appendChild(licenceBlock(e));
      tags.set(e.tags || [], { force: !!other });
    }

    function licenceBlock(e) {
      var b = F.libraryBadge(e);
      var lic = e.licence || null;
      var hasUrl = !!(lic && typeof lic.url === 'string' && /^https:\/\//.test(lic.url));
      var read = null;
      if (hasUrl) {
        read = h('button', { class: 'link-btn os-link os-licence-read', type: 'button', text: 'Read the licence', title: 'Open the licence in your browser' });
        read.addEventListener('click', function () { actions.openLicence(e); });
      }
      return h('div', { class: 'os-licence os-licence--' + b.badge },
        h('div', { class: 'os-licence-head' },
          h('span', { class: 'os-licence-badge', text: b.short }),
          h('span', { class: 'os-licence-name', text: lic ? lic.name || 'Licence unclear' : 'Licence unknown' })),
        h('span', { class: 'os-licence-text', text: LICENCE_TEXT[b.badge] }),
        lic && lic.creditLine ? h('span', { class: 'os-licence-credit' }, h('span', { class: 'os-licence-credit-label', text: 'Credit line ' }), lic.creditLine) : null,
        read);
    }

    function show(e, how) {
      var other = !entry || entry.id !== e.id;
      entry = e;
      fill(e, other);
      el.hidden = false;
      if (how && how.focusTags) tags.focus();
    }

    function hide(focusBack) {
      if (el.hidden) return;
      el.hidden = true;
      entry = null;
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
      update: function (e) { if (entry && e && e.id === entry.id) { entry = e; fill(e, false); } },
      hide: hide,
      dispose: function () { tags.dispose(); },
    };
  }

  LIB.createDrawer = createDrawer;
})();
