'use strict';

const { normalizeTags } = require('./library');

const MAX_SHARED_TAGS = 200;

// Renames a tag everywhere it is kept: settings.tags, settings.categoryTags and every
// library entry that has it (matched case-insensitively, like the library's own tag
// filter). A tag the new name already exists as is merged into it. Returns the new
// settings object (the input is not changed); the caller saves it. Removing a tag from
// settings.tags is a plain settings update and touches nothing else.
function renameTag(settings, library, from, to) {
  const [name] = normalizeTags([to]);
  if (!name) throw new Error('Invalid tags');
  const key = String(from == null ? '' : from).trim().toLowerCase();
  const rewrite = (tags, max) => normalizeTags(tags.map((t) => (t.toLowerCase() === key ? name : t)), max);
  const has = (tags) => tags.some((t) => t.toLowerCase() === key);

  const out = JSON.parse(JSON.stringify(settings));
  if (Array.isArray(out.tags) && has(out.tags)) out.tags = rewrite(out.tags, MAX_SHARED_TAGS);
  if (out.categoryTags && typeof out.categoryTags === 'object') {
    for (const id of Object.keys(out.categoryTags)) {
      if (Array.isArray(out.categoryTags[id]) && has(out.categoryTags[id])) out.categoryTags[id] = rewrite(out.categoryTags[id]);
    }
  }
  for (const e of library.entries()) {
    if (Array.isArray(e.tags) && has(e.tags)) library.setTags(e.id, rewrite(e.tags));
  }
  return out;
}

module.exports = { renameTag };
