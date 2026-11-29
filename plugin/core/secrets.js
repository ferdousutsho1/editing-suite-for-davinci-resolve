'use strict';

const fs = require('fs');
const path = require('path');

// API keys and tokens, one per (source, field). Each value is encrypted with Electron's
// safeStorage and kept as base64 ciphertext in secrets.json. Nothing here ever writes a
// plain-text value, and nothing returns one except get().
function createSecrets({ safeStorage, file }) {
  const tmp = file + '.tmp';

  // {sourceId: {field: base64}}, with null prototypes so ids like "__proto__" are plain keys.
  // Only a missing file or one that isn't JSON reads as empty. Any other read error (a
  // transient EBUSY, say) is thrown: answering "empty" would let the next write drop every key.
  function read() {
    const out = Object.create(null);
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e && e.code === 'ENOENT') return out;
      throw e;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return out;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [id, fields] of Object.entries(parsed)) {
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue;
      const row = Object.create(null);
      for (const [name, v] of Object.entries(fields)) {
        if (typeof v === 'string') row[name] = v;
      }
      out[id] = row;
    }
    return out;
  }

  function write(data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  }

  function check(sourceId, field) {
    if (typeof sourceId !== 'string' || !sourceId) throw new Error('Invalid source id');
    if (field !== undefined && (typeof field !== 'string' || !field)) throw new Error('Invalid field');
  }

  return {
    // An empty value removes the field (which needs no encryption).
    set(sourceId, field, value) {
      check(sourceId, field);
      const removing = value == null || value === '';
      if (!removing && typeof value !== 'string') throw new Error('Invalid value');
      if (!removing && !safeStorage.isEncryptionAvailable()) throw new Error('Encryption unavailable');
      const data = read();
      if (removing) {
        if (!data[sourceId] || !(field in data[sourceId])) return;
        delete data[sourceId][field];
        if (!Object.keys(data[sourceId]).length) delete data[sourceId];
      } else {
        const cipher = safeStorage.encryptString(value);
        data[sourceId] = data[sourceId] || Object.create(null);
        data[sourceId][field] = Buffer.from(cipher).toString('base64');
      }
      write(data);
    },

    // The decrypted value, or null when it is missing or can't be decrypted.
    get(sourceId, field) {
      check(sourceId, field);
      const b64 = (read()[sourceId] || {})[field];
      if (typeof b64 !== 'string') return null;
      try {
        if (!safeStorage.isEncryptionAvailable()) return null;
        return safeStorage.decryptString(Buffer.from(b64, 'base64'));
      } catch (e) {
        return null;
      }
    },

    has(sourceId, field) {
      check(sourceId, field);
      return typeof (read()[sourceId] || {})[field] === 'string';
    },

    clear(sourceId) {
      check(sourceId);
      const data = read();
      if (!(sourceId in data)) return;
      delete data[sourceId];
      write(data);
    },
  };
}

module.exports = { createSecrets };
