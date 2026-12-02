// VAULT - the only place a credential is stored.
//
// Design:
//   * AES-256-GCM, authenticated: a tampered ciphertext fails to decrypt rather
//     than returning something plausible.
//   * The master key is NOT in the database. It is read from ULTRON_VAULT_KEY
//     (base64, for hosted deployments) or from ULTRON_VAULT_KEY_FILE on disk,
//     created with mode 0600 inside a 0700 directory. A database dump on its own
//     therefore reveals no secret.
//   * Every secret is bound to its owner and name as additional authenticated
//     data, so a row copied into another account's name will not decrypt.
//   * Reads are audited. Values are never listed, logged or returned to a browser.
//
// System secrets (scope 'system', no user) exist for server-only credentials such
// as the Gemini API key. A user secret (scope 'user') belongs to exactly one user.

import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { all, get, run, id, now } from './db.mjs';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const KEY_VERSION = 1;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/;

let cachedKey = null;

function keyFile() {
  return path.resolve(process.env.ULTRON_VAULT_KEY_FILE || './.ultron/vault.key');
}

function loadKey() {
  if (cachedKey) return cachedKey;

  const fromEnv = process.env.ULTRON_VAULT_KEY;
  if (fromEnv) {
    const key = Buffer.from(fromEnv, 'base64');
    if (key.length !== KEY_BYTES) {
      throw new Error('ULTRON_VAULT_KEY must be 32 bytes, base64 encoded.');
    }
    cachedKey = key;
    return cachedKey;
  }

  const file = keyFile();
  if (!existsSync(file)) {
    const directory = path.dirname(file);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    // 'wx' fails if another process created the file a moment ago, instead of
    // overwriting a key that is already protecting data.
    try {
      writeFileSync(file, randomBytes(KEY_BYTES), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const stat = statSync(file);
  if ((stat.mode & 0o077) !== 0) {
    throw new Error(`Vault key file ${file} is readable by other users. Run: chmod 600 ${file}`);
  }
  const key = readFileSync(file);
  if (key.length !== KEY_BYTES) {
    throw new Error(`Vault key file ${file} must hold exactly 32 bytes.`);
  }
  cachedKey = key;
  return cachedKey;
}

function fingerprint(key = loadKey()) {
  return createHash('sha256').update(key).digest('hex').slice(0, 12);
}

function encrypt(value, userId, name) {
  const key = loadKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(Buffer.from(`${userId || 'system'}:${name}`));
  const ciphertext = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

function decrypt(row) {
  const key = loadKey();
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(row.iv, 'base64'));
  decipher.setAAD(Buffer.from(`${row.user_id || 'system'}:${row.name}`));
  decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(row.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function accessLog({ userId, name, action, allowed, ip, requestId }) {
  try {
    run(
      `INSERT INTO vault_access_log (id, user_id, name, action, allowed, ip, request_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id('vlog'), userId || null, name, action, allowed ? 1 : 0, ip || null, requestId || null, now()
    );
  } catch { /* the audit trail must never break the caller */ }
}

export function assertName(name) {
  const value = String(name || '').trim();
  if (!NAME_RE.test(value)) {
    throw Object.assign(
      new Error('A secret name must be 2-80 characters: letters, digits, dot, underscore or dash, starting with a letter or digit.'),
      { status: 400, code: 'BAD_SECRET_NAME' }
    );
  }
  return value;
}

export function setSecret({ userId = null, scope = 'user', name, value, ip = null, requestId = null }) {
  if (scope !== 'user' && scope !== 'system') {
    throw Object.assign(new Error('Secret scope must be user or system.'), { status: 400, code: 'BAD_SCOPE' });
  }
  if (scope === 'user' && !userId) {
    throw Object.assign(new Error('A user secret needs a user.'), { status: 400, code: 'BAD_SCOPE' });
  }
  const cleanName = assertName(name);
  if (value === undefined || value === null || String(value).trim() === '') {
    throw Object.assign(new Error('A secret needs a value.'), { status: 400, code: 'EMPTY_SECRET' });
  }
  const encrypted = encrypt(value, userId, cleanName);
  const at = now();
  run(
    `INSERT INTO vault_secrets (id, user_id, scope, name, ciphertext, iv, tag, key_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope, name, IFNULL(user_id, '')) DO UPDATE SET
       ciphertext = excluded.ciphertext,
       iv = excluded.iv,
       tag = excluded.tag,
       key_version = excluded.key_version,
       updated_at = excluded.updated_at`,
    id('vlt'), userId, scope, cleanName,
    encrypted.ciphertext, encrypted.iv, encrypted.tag, KEY_VERSION, at, at
  );
  accessLog({ userId, name: cleanName, action: 'write', allowed: true, ip, requestId });
  return { name: cleanName, scope, updatedAt: at };
}

function rowFor({ userId = null, scope = 'user', name }) {
  if (scope === 'system') {
    return get("SELECT * FROM vault_secrets WHERE scope = 'system' AND name = ? AND user_id IS NULL", name);
  }
  return get("SELECT * FROM vault_secrets WHERE scope = 'user' AND name = ? AND user_id = ?", name, userId);
}

export function hasSecret({ userId = null, scope = 'user', name }) {
  return Boolean(rowFor({ userId, scope, name }));
}

export function hasSystemSecret(name) {
  try {
    return Boolean(get("SELECT 1 AS found FROM vault_secrets WHERE scope = 'system' AND name = ? AND user_id IS NULL", name));
  } catch {
    return false;
  }
}

// The only function that returns a plaintext secret. It is called by other server
// modules, never by a request handler that returns it to a browser.
export function revealSecret({ userId = null, scope = 'user', name, ip = null, requestId = null, reason = 'read' }) {
  const row = rowFor({ userId, scope, name });
  if (!row) {
    accessLog({ userId, name, action: 'read', allowed: false, ip, requestId });
    return null;
  }
  try {
    const value = decrypt(row);
    accessLog({ userId, name, action: reason, allowed: true, ip, requestId });
    return value;
  } catch (error) {
    accessLog({ userId, name, action: 'read_failed', allowed: false, ip, requestId });
    throw Object.assign(
      new Error(`The stored secret "${name}" could not be decrypted. The vault key may have changed.`),
      { status: 500, code: 'VAULT_DECRYPT_FAILED' }
    );
  }
}

export function getSystemSecret(name, context = {}) {
  return revealSecret({ scope: 'system', name, reason: 'system_read', ...context });
}

export function listSecrets(userId) {
  return all(
    `SELECT name, scope, created_at, updated_at, rotated_at, key_version
       FROM vault_secrets WHERE scope = 'user' AND user_id = ? ORDER BY name`,
    userId
  ).map((row) => ({
    name: row.name,
    scope: row.scope,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    rotatedAt: row.rotated_at,
    keyVersion: row.key_version,
    // A value is never included here, by design.
    value: undefined,
  }));
}

export function listSystemSecretNames() {
  return all("SELECT name, updated_at, rotated_at FROM vault_secrets WHERE scope = 'system' AND user_id IS NULL ORDER BY name")
    .map((row) => ({ name: row.name, updatedAt: row.updated_at, rotatedAt: row.rotated_at }));
}

export function deleteSecret({ userId = null, scope = 'user', name, ip = null, requestId = null }) {
  const row = rowFor({ userId, scope, name });
  if (!row) return false;
  run('DELETE FROM vault_secrets WHERE id = ?', row.id);
  accessLog({ userId, name, action: 'delete', allowed: true, ip, requestId });
  return true;
}

// Rotation re-encrypts with a fresh IV and (optionally) a new value, keeping the
// same name so callers do not need to change.
export function rotateSecret({ userId = null, scope = 'user', name, value, ip = null, requestId = null }) {
  const row = rowFor({ userId, scope, name });
  if (!row) {
    throw Object.assign(new Error(`No secret named "${name}" exists.`), { status: 404, code: 'SECRET_NOT_FOUND' });
  }
  let nextValue;
  if (value !== undefined && value !== null && String(value).trim() !== '') {
    nextValue = String(value);
  } else {
    nextValue = decrypt(row);
  }
  const encrypted = encrypt(nextValue, userId, name);
  const at = now();
  run(
    `UPDATE vault_secrets SET ciphertext = ?, iv = ?, tag = ?, key_version = ?, updated_at = ?, rotated_at = ?
      WHERE id = ?`,
    encrypted.ciphertext, encrypted.iv, encrypted.tag, KEY_VERSION, at, at, row.id
  );
  accessLog({ userId, name, action: 'rotate', allowed: true, ip, requestId });
  return { name, scope, rotatedAt: at };
}

export function status() {
  let keyReady = false;
  let keyError = null;
  let keyLocation = process.env.ULTRON_VAULT_KEY ? 'ULTRON_VAULT_KEY environment variable' : keyFile();
  try {
    loadKey();
    keyReady = true;
  } catch (error) {
    keyError = error.message;
  }
  let userSecrets = 0;
  let systemSecrets = 0;
  let accessEntries = 0;
  try {
    userSecrets = Number(get("SELECT COUNT(*) AS n FROM vault_secrets WHERE scope = 'user'")?.n) || 0;
    systemSecrets = Number(get("SELECT COUNT(*) AS n FROM vault_secrets WHERE scope = 'system'")?.n) || 0;
    accessEntries = Number(get('SELECT COUNT(*) AS n FROM vault_access_log')?.n) || 0;
  } catch { /* tables appear after migration */ }
  return {
    service: 'VAULT',
    state: keyReady ? 'ready' : 'blocked',
    algorithm: ALGORITHM,
    keyBytes: KEY_BYTES,
    keyVersion: KEY_VERSION,
    keyLocation,
    keySeparatedFromDatabase: true,
    keyFingerprint: keyReady ? fingerprint() : null,
    keyError,
    userSecrets,
    systemSecrets,
    accessEntries,
    note: 'Secrets are encrypted at rest. Listings never include values, and every read is logged.',
  };
}

export function recentAccess(limit = 50) {
  return all('SELECT * FROM vault_access_log ORDER BY created_at DESC LIMIT ?', Math.min(Math.max(Number(limit) || 50, 1), 200));
}
