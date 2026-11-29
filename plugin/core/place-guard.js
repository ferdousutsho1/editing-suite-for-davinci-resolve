'use strict';

// The checks every placer makes at the click, shared by Clip Grabber and Open Shelf:
// the Resolve context as it is now, and whether it still matches what the player showed.

/**
 * The snapshot at the click. A stale context (the read timed out and the bridge
 * answered with the last one) is read again once; still stale means Resolve is busy.
 * @param {() => Promise<object>} getContext the Resolve context (bridge.getContext)
 * @returns {Promise<object>}
 */
async function snapshot(getContext) {
  let ctx = await getContext();
  if (ctx && ctx.stale) ctx = await getContext();
  return ctx || {};
}

/**
 * The reason the snapshot's timeline `tl` no longer matches what the player showed
 * (`expect`, from the request), or null. The player is in slot mode exactly when the
 * timeline has In/Out marks and a readable rate (player-logic modeFor).
 * @param {{timelineId: string|null, mode: 'slot'|'free', marks: {in: number, out: number}|null}|undefined} expect
 * @param {object} tl the snapshot's timeline
 * @returns {null|'TIMELINE_CHANGED'|'MODE_CHANGED'|'MARKS_CHANGED'}
 */
function changedSince(expect, tl) {
  if (!expect) return null;
  if (expect.timelineId !== tl.id) return 'TIMELINE_CHANGED';
  const mode = tl.marks && typeof tl.fps === 'number' && tl.fps > 0 ? 'slot' : 'free';
  if (expect.mode !== mode) return 'MODE_CHANGED';
  if (mode === 'slot' && (!expect.marks || expect.marks.in !== tl.marks.in || expect.marks.out !== tl.marks.out)) {
    return 'MARKS_CHANGED';
  }
  return null;
}

module.exports = { snapshot, changedSince };
