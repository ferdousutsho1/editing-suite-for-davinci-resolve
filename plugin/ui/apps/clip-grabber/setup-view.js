'use strict';

// First-run setup card, shown instead of the main screen while yt-dlp or
// ffmpeg is missing. mountSetup(el, suite, tools, onReady) -> cleanup
// tools is tools:status's {ytdlp, ffmpeg, node}: a path each, or null.
(function () {
  var Shell = globalThis.Shell;
  var CG = (globalThis.ClipGrabber = globalThis.ClipGrabber || {});
  var h = Shell.h;
  var FFMPEG_CMD = 'winget install Gyan.FFmpeg';

  function mountSetup(el, suite, initialTools, onReady) {
    var tools = initialTools || {};
    var disposed = false;
    var installing = false;
    var installError = null;
    var list = h('ul', { class: 'setup-list' });
    var foot = h('div', { class: 'setup-foot' });
    var title = h('h1', { id: 'setup-title', class: 'cg-title', tabindex: '-1', text: 'One quick setup' });
    var cardEl = null;

    function badge(ok) {
      return h('span', { class: 'setup-badge ' + (ok ? 'is-ok' : 'is-missing') },
        Shell.icon(ok ? 'check' : 'alert', 14, ok ? 2.4 : 2.2));
    }

    function item(ok, title, desc, extra) {
      return h('li', { class: 'setup-item' }, badge(ok),
        h('div', { class: 'setup-text' },
          h('span', { class: 'setup-name', text: title }),
          h('span', { class: 'setup-desc', text: desc })),
        extra || null);
    }

    function render() {
      // Re-rendering replaces the buttons; keep focus on the equivalent control.
      var hadFocus = cardEl && (cardEl.contains(document.activeElement) || document.activeElement === document.body);
      Shell.clear(list);
      Shell.clear(foot);

      var ytExtra = null;
      var copy = null;
      if (!tools.ytdlp) {
        // aria-disabled while installing (not disabled), so focus stays on it.
        ytExtra = h('button', { class: 'btn btn--md btn--primary', type: 'button',
          'aria-disabled': installing ? 'true' : null, 'aria-busy': installing ? 'true' : null },
          installing ? h('span', { class: 'spinner' }) : null, h('span', { text: installing ? 'Installing…' : 'Install' }));
        ytExtra.addEventListener('click', install);
      }
      list.appendChild(item(!!tools.ytdlp,
        tools.ytdlp ? 'yt-dlp — found' : 'yt-dlp — not installed',
        installError ? 'Install failed: ' + installError
          : tools.ytdlp ? tools.ytdlp : 'The downloader. About 18 MB, from the official GitHub release.',
        ytExtra));
      list.appendChild(item(!!tools.ffmpeg,
        tools.ffmpeg ? 'ffmpeg — found' : 'ffmpeg — not installed',
        tools.ffmpeg ? tools.ffmpeg : 'Joins and converts video. Install it with the command below.'));
      list.appendChild(item(!!tools.node,
        tools.node ? 'Node.js — found' : 'Node.js — not found',
        tools.node ? 'Used by yt-dlp to read YouTube pages' : 'Recommended: some YouTube videos need it. Install it from nodejs.org, then restart DaVinci Resolve.'));

      if (!tools.ffmpeg) {
        copy = h('button', { class: 'btn btn--sm', type: 'button', text: 'Copy' });
        copy.addEventListener('click', function () {
          var done = function () { copy.textContent = 'Copied'; };
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(FFMPEG_CMD).then(done, function () { Shell.toast('Select the command and copy it.', { kind: 'info' }); });
          }
        });
        foot.appendChild(h('p', { class: 'setup-note' },
          'Install ffmpeg by running this in a terminal, then restart DaVinci Resolve (it reads PATH only when it starts):'));
        foot.appendChild(h('div', { class: 'cmd-row' }, h('code', { class: 'cmd', text: FFMPEG_CMD }), copy));
      } else {
        foot.appendChild(h('p', { class: 'setup-note',
          text: 'If ffmpeg were missing, you would see the command to install it here.' }));
      }
      if (hadFocus) (ytExtra || copy || title).focus();
    }

    function install() {
      if (installing) return;
      installing = true;
      installError = null;
      render();
      suite.tools.installYtDlp().then(function (t) {
        if (disposed) return;
        tools = t || tools;
        installing = false;
        if (tools.ytdlp && tools.ffmpeg) {
          Shell.toast('yt-dlp installed', { kind: 'success' });
          onReady();
          return;
        }
        render();
      }, function (err) {
        if (disposed) return;
        installing = false;
        installError = Shell.errorText(err);
        render();
      });
    }

    el.appendChild(h('div', { class: 'setup-wrap' },
      cardEl = h('section', { class: 'setup-card', 'aria-labelledby': 'setup-title' },
        h('div', { class: 'stack' },
          title,
          h('p', { class: 'setup-lead', text: 'Clip Grabber uses two free tools to download and convert video. We checked your machine:' })),
        list, foot)));
    render();

    return function () { disposed = true; };
  }

  CG.mountSetup = mountSetup;
})();
