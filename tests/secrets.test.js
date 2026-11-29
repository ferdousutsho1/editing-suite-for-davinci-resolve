'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSecrets } = require('../plugin/core/secrets');

// A stand-in for Electron's safeStorage: reversible, but nothing like the plain text.
function fakeSafeStorage(available = true) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (s) => Buffer.from(Buffer.from(s, 'utf8').reverse().map((b) => b ^ 0x5a)),
    decryptString: (buf) => Buffer.from(Buffer.from(buf).map((b) => b ^ 0x5a)).reverse().toString('utf8'),
  };
}

function fixture(available = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secrets-'));
  const file = path.join(dir, 'sub', 'secrets.json');
  return { dir, file, secrets: createSecrets({ safeStorage: fakeSafeStorage(available), file }) };
}

test('set then get round-trips, and has() reflects it', () => {
  const { secrets } = fixture();
  assert.equal(secrets.has('pexels', 'apiKey'), false);
  assert.equal(secrets.get('pexels', 'apiKey'), null);
  secrets.set('pexels', 'apiKey', 'sk-test-12345');
  assert.equal(secrets.has('pexels', 'apiKey'), true);
  assert.equal(secrets.get('pexels', 'apiKey'), 'sk-test-12345');
  assert.equal(secrets.has('pexels', 'other'), false);
  assert.equal(secrets.has('pixabay', 'apiKey'), false);
});

test('values are stored as base64 ciphertext, never as plain text', () => {
  const { secrets, file } = fixture();
  secrets.set('pexels', 'apiKey', 'sk-test-12345');
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('sk-test-12345'));
  assert.ok(!raw.includes(Buffer.from('sk-test-12345').toString('base64')));
  const stored = JSON.parse(raw).pexels.apiKey;
  assert.match(stored, /^[A-Za-z0-9+/=]+$/);
});

test('set throws "Encryption unavailable" and writes nothing when safeStorage is unavailable', () => {
  const { secrets, file } = fixture(false);
  assert.throws(() => secrets.set('pexels', 'apiKey', 'sk-test-12345'), /^Error: Encryption unavailable$/);
  assert.equal(fs.existsSync(file), false);
});

test('clear removes every field of one source only', () => {
  const { secrets } = fixture();
  secrets.set('freesound', 'clientId', 'id');
  secrets.set('freesound', 'clientSecret', 'secret');
  secrets.set('pexels', 'apiKey', 'k');
  secrets.clear('freesound');
  assert.equal(secrets.has('freesound', 'clientId'), false);
  assert.equal(secrets.has('freesound', 'clientSecret'), false);
  assert.equal(secrets.get('pexels', 'apiKey'), 'k');
  secrets.clear('never-set');
});

test('an empty value removes the field', () => {
  const { secrets } = fixture();
  secrets.set('pexels', 'apiKey', 'k');
  secrets.set('pexels', 'apiKey', '');
  assert.equal(secrets.has('pexels', 'apiKey'), false);
});

test('a new instance on the same file sees the stored keys', () => {
  const { secrets, file } = fixture();
  secrets.set('pexels', 'apiKey', 'k1');
  const again = createSecrets({ safeStorage: fakeSafeStorage(), file });
  assert.equal(again.get('pexels', 'apiKey'), 'k1');
});

test('writes are atomic: no temp file is left behind', () => {
  const { secrets, file } = fixture();
  secrets.set('pexels', 'apiKey', 'k1');
  secrets.set('pexels', 'apiKey', 'k2');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['secrets.json']);
});

test('a corrupt or foreign file reads as empty and is recoverable', () => {
  const { secrets, file } = fixture();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{not json');
  assert.equal(secrets.has('pexels', 'apiKey'), false);
  assert.equal(secrets.get('pexels', 'apiKey'), null);
  secrets.set('pexels', 'apiKey', 'k');
  assert.equal(secrets.get('pexels', 'apiKey'), 'k');
});

test('a value that cannot be decrypted reads as null', () => {
  const { secrets, file } = fixture();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ pexels: { apiKey: 'AAAA' } }));
  const broken = createSecrets({
    safeStorage: { isEncryptionAvailable: () => true, decryptString: () => { throw new Error('bad'); } },
    file,
  });
  assert.equal(broken.has('pexels', 'apiKey'), true);
  assert.equal(broken.get('pexels', 'apiKey'), null);
  assert.ok(secrets);
});

test('ids such as __proto__ are plain keys and do not pollute anything', () => {
  const { secrets } = fixture();
  secrets.set('__proto__', 'polluted', 'x');
  assert.equal({}.polluted, undefined);
  assert.equal(secrets.get('__proto__', 'polluted'), 'x');
});

// R11b: only a missing file or one that isn't JSON counts as empty. Any other read error
// (a transient EBUSY from a virus scanner, say) must not lead to a write that drops keys.
test('a read error other than a missing file is thrown, and nothing is written', (t) => {
  const { secrets, file } = fixture();
  secrets.set('pexels', 'apiKey', 'k1');
  secrets.set('giphy', 'apiKey', 'k2');
  const before = fs.readFileSync(file, 'utf8');
  const realRead = fs.readFileSync;
  t.after(() => { fs.readFileSync = realRead; });
  fs.readFileSync = (p, ...rest) => {
    if (path.resolve(String(p)) === path.resolve(file)) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
    return realRead(p, ...rest);
  };
  assert.throws(() => secrets.set('pixabay', 'apiKey', 'k3'), { code: 'EBUSY' });
  assert.throws(() => secrets.set('pexels', 'apiKey', ''), { code: 'EBUSY' });
  assert.throws(() => secrets.clear('giphy'), { code: 'EBUSY' });
  fs.readFileSync = realRead;
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(secrets.get('pexels', 'apiKey'), 'k1');
  assert.equal(secrets.get('giphy', 'apiKey'), 'k2');
});

test('clearing works without encryption: an empty value and clear()', () => {
  const { file, secrets } = fixture();
  secrets.set('pexels', 'apiKey', 'k1');
  secrets.set('freesound', 'clientId', 'id');
  secrets.set('giphy', 'apiKey', 'k2');
  const locked = createSecrets({ safeStorage: fakeSafeStorage(false), file });
  locked.set('pexels', 'apiKey', '');
  locked.clear('freesound');
  assert.equal(locked.has('pexels', 'apiKey'), false);
  assert.equal(locked.has('freesound', 'clientId'), false);
  assert.equal(secrets.get('giphy', 'apiKey'), 'k2');
  assert.throws(() => locked.set('pexels', 'apiKey', 'new'), /^Error: Encryption unavailable$/);
});
