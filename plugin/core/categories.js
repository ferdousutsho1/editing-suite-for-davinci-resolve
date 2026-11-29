'use strict';

// The seven kinds of media the suite saves. `folder` is the on-disk folder (under
// `Open Shelf` for the Open Shelf ones) and `bin` the Resolve bin of the same name.
// Clip Grabber's category is "Clip Grabber" in bins and folders, "B-roll" in the Library.
const defs = [
  { id: 'broll', app: 'clip-grabber', folder: 'Clip Grabber', bin: 'Clip Grabber', label: 'B-roll' },
  { id: 'music', app: 'open-shelf', folder: 'Music', bin: 'Music', label: 'Music' },
  { id: 'sfx', app: 'open-shelf', folder: 'SFX', bin: 'SFX', label: 'SFX' },
  { id: 'video', app: 'open-shelf', folder: 'Videos', bin: 'Videos', label: 'Videos' },
  { id: 'image', app: 'open-shelf', folder: 'Images', bin: 'Images', label: 'Images' },
  { id: 'gif', app: 'open-shelf', folder: 'GIFs', bin: 'GIFs', label: 'GIFs' },
  { id: 'sticker', app: 'open-shelf', folder: 'Stickers', bin: 'Stickers', label: 'Stickers' },
];

const CATEGORIES = Object.freeze(Object.fromEntries(defs.map((d) => [d.id, Object.freeze(d)])));
const CATEGORY_IDS = Object.freeze(defs.map((d) => d.id));
const OPEN_SHELF_IDS = Object.freeze(defs.filter((d) => d.app === 'open-shelf').map((d) => d.id));

// Each category's tag, and the clip colour of the Open Shelf ones (b-roll uses the
// clipColor setting). Settings start from these.
const DEFAULT_CATEGORY_TAGS = Object.freeze({
  broll: 'B-roll', music: 'BGM', sfx: 'SFX', video: 'Stock Video', image: 'Stock Image', gif: 'GIF', sticker: 'Sticker',
});
const DEFAULT_CATEGORY_COLORS = Object.freeze({
  music: 'Teal', sfx: 'Blue', video: 'Purple', image: 'Lime', gif: 'Pink', sticker: 'Pink',
});

module.exports = { CATEGORIES, CATEGORY_IDS, OPEN_SHELF_IDS, DEFAULT_CATEGORY_TAGS, DEFAULT_CATEGORY_COLORS };
