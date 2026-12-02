// ULTRON OS - persistence layer.
// Zero dependencies: Node's built-in SQLite (node:sqlite, Node >= 22.5).
//
// The schema is not created here any more; migrations.mjs owns it. This module
// opens the database, runs any migrations that are pending, and exposes the small
// query surface the rest of the server uses. Opening it twice (as a test does)
// applies each migration once, because the ledger records what has run.

import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

import { runMigrations, migrationState } from './migrations.mjs';

const DB_PATH = process.env.ULTRON_DB || './ultron.db';

export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');

// Applied once per database, in a transaction each. The report is exported so
// /api/health can show exactly what ran at boot.
export const migrationReport = runMigrations(db);

export const schemaState = () => migrationState(db);

export const now = () => new Date().toISOString();
export const id = (prefix) => `${prefix}_${randomUUID()}`;

export const all = (sql, ...params) => db.prepare(sql).all(...params);
export const get = (sql, ...params) => db.prepare(sql).get(...params);
export const run = (sql, ...params) => db.prepare(sql).run(...params);

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

export function audit({ userId = null, action, subject = null, meta = null, ip = null }) {
  run(
    `INSERT INTO audit_log (id, user_id, action, subject, meta, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id('aud'), userId, action, subject,
    meta === null ? null : JSON.stringify(meta).slice(0, 4000),
    ip, now()
  );
}

// Sessions are removed only when they have expired AND are not needed for the
// revocation list. A revoked-but-unexpired session stays as a row so it cannot be
// silently resurrected.
export function pruneSessions() {
  run('DELETE FROM sessions WHERE expires_at < ?', now());
}

export function count(sql, ...params) {
  const row = get(sql, ...params);
  if (!row) return 0;
  const value = Object.values(row)[0];
  return Number(value) || 0;
}

export function ping() {
  try {
    const row = get('SELECT 1 AS ok');
    return row?.ok === 1;
  } catch {
    return false;
  }
}

export function closeDb() {
  try { db.close(); } catch { /* already closed */ }
}
