// MEMORY - permission-aware persistent memory.
//
// Four separate things are kept apart on purpose:
//   preference  a lasting instruction from the user ("I prefer short answers")
//   project     context that belongs to a piece of work
//   fact        a durable fact the user confirmed
//   summary     a compact record of an earlier conversation
//
// The current conversation is NOT memory; it lives in conversations.mjs and is
// never copied here automatically. Nothing becomes permanent by being said once.
//
// Every memory carries provenance (where it came from), can be reviewed, edited,
// pinned, archived or deleted by its owner, and can expire. Secrets are refused
// outright rather than stored and hidden later.

import { all, get, run, id, now } from './db.mjs';
import { containsSecret, redact, recordSecurityEvent } from './aegis.mjs';

export const MEMORY_SCOPES = ['preference', 'project', 'fact', 'summary', 'note'];
export const MEMORY_STATUSES = ['active', 'archived'];

function scopeOf(value) {
  const scope = String(value || 'preference').toLowerCase();
  return MEMORY_SCOPES.includes(scope) ? scope : 'preference';
}

function assertClean(text, field) {
  if (containsSecret(text)) {
    throw Object.assign(
      new Error(`The ${field} looks like it contains a credential. ULTRON does not store passwords, API keys or tokens in memory.`),
      { status: 400, code: 'SECRET_REFUSED' }
    );
  }
}

export function createMemory({
  userId, title, content, kind = 'note', scope = 'preference',
  source = 'you', provenance = null, expiresAt = null, pinned = false,
  ip = null, requestId = null,
}) {
  const cleanTitle = String(title || '').trim().slice(0, 160);
  const cleanContent = String(content || '').trim().slice(0, 8000);
  if (!cleanTitle) throw Object.assign(new Error('Give the memory a short title.'), { status: 400, code: 'MISSING_TITLE' });
  if (!cleanContent) throw Object.assign(new Error('The memory needs some content.'), { status: 400, code: 'MISSING_CONTENT' });
  assertClean(cleanTitle, 'title');
  assertClean(cleanContent, 'content');

  const at = now();
  const memoryId = id('mem');
  run(
    `INSERT INTO memories
      (id, user_id, kind, title, content, source, created_at, updated_at, scope, pinned, status, expires_at, provenance)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    memoryId, userId, String(kind || 'note').slice(0, 40), cleanTitle, cleanContent,
    String(source || 'you').slice(0, 80), at, at, scopeOf(scope), pinned ? 1 : 0,
    expiresAt, provenance ? JSON.stringify(provenance).slice(0, 2000) : 'user-entered'
  );

  recordSecurityEvent({
    category: 'memory', type: 'memory.created', severity: 'info', outcome: 'allowed',
    userId, subject: memoryId, detail: { scope: scopeOf(scope), chars: cleanContent.length }, ip, requestId,
  });

  return get('SELECT * FROM memories WHERE id = ?', memoryId);
}

export function listMemories(userId, { scope = null, status = 'active', limit = 100, offset = 0, sort = 'recent' } = {}) {
  const clauses = ['user_id = ?'];
  const params = [userId];
  if (scope && MEMORY_SCOPES.includes(String(scope))) {
    clauses.push('scope = ?');
    params.push(String(scope));
  }
  if (status && MEMORY_STATUSES.includes(String(status))) {
    clauses.push('status = ?');
    params.push(String(status));
  }
  const order = sort === 'title' ? 'title ASC' : sort === 'oldest' ? 'created_at ASC' : 'pinned DESC, created_at DESC';
  const rows = all(
    `SELECT * FROM memories WHERE ${clauses.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...params, Math.min(Math.max(Number(limit) || 100, 1), 500), Math.max(Number(offset) || 0, 0)
  );
  const total = get(`SELECT COUNT(*) AS n FROM memories WHERE ${clauses.join(' AND ')}`, ...params);
  return { rows, total: Number(total?.n) || 0 };
}

export function getMemory(userId, memoryId) {
  return get('SELECT * FROM memories WHERE id = ? AND user_id = ?', memoryId, userId) || null;
}

export function updateMemory({ userId, memoryId, title, content, scope, pinned, status, expiresAt, ip = null, requestId = null }) {
  const row = getMemory(userId, memoryId);
  if (!row) throw Object.assign(new Error('That memory does not exist.'), { status: 404, code: 'NOT_FOUND' });

  const nextTitle = title === undefined ? row.title : String(title).trim().slice(0, 160);
  const nextContent = content === undefined ? row.content : String(content).trim().slice(0, 8000);
  if (!nextTitle) throw Object.assign(new Error('A memory needs a title.'), { status: 400, code: 'MISSING_TITLE' });
  if (!nextContent) throw Object.assign(new Error('A memory needs content.'), { status: 400, code: 'MISSING_CONTENT' });
  assertClean(nextTitle, 'title');
  assertClean(nextContent, 'content');

  const nextScope = scope === undefined ? row.scope : scopeOf(scope);
  const nextStatus = status === undefined
    ? row.status
    : (MEMORY_STATUSES.includes(String(status)) ? String(status) : row.status);
  const nextPinned = pinned === undefined ? row.pinned : (pinned ? 1 : 0);
  const nextExpiry = expiresAt === undefined ? row.expires_at : expiresAt;

  run(
    `UPDATE memories SET title = ?, content = ?, scope = ?, pinned = ?, status = ?, expires_at = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`,
    nextTitle, nextContent, nextScope, nextPinned, nextStatus, nextExpiry, now(), row.id, userId
  );

  recordSecurityEvent({
    category: 'memory', type: 'memory.updated', severity: 'info', outcome: 'allowed',
    userId, subject: row.id, detail: { scope: nextScope, status: nextStatus }, ip, requestId,
  });

  return getMemory(userId, row.id);
}

export function deleteMemory({ userId, memoryId, ip = null, requestId = null }) {
  const row = getMemory(userId, memoryId);
  if (!row) return false;
  run('DELETE FROM memories WHERE id = ? AND user_id = ?', row.id, userId);
  recordSecurityEvent({
    category: 'memory', type: 'memory.deleted', severity: 'info', outcome: 'allowed',
    userId, subject: row.id, detail: { scope: row.scope }, ip, requestId,
  });
  return true;
}

export function deleteAllMemories(userId, { ip = null, requestId = null } = {}) {
  const count = Number(get('SELECT COUNT(*) AS n FROM memories WHERE user_id = ?', userId)?.n) || 0;
  run('DELETE FROM memories WHERE user_id = ?', userId);
  recordSecurityEvent({
    category: 'memory', type: 'memory.cleared', severity: 'medium', outcome: 'allowed',
    userId, detail: { deleted: count }, ip, requestId,
  });
  return count;
}

// Archives memories whose expiry has passed. Called by the retention job; never
// deletes anything on its own.
export function archiveExpired() {
  const at = now();
  const rows = all(
    "SELECT id, user_id FROM memories WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?",
    at
  );
  for (const row of rows) {
    run("UPDATE memories SET status = 'archived', updated_at = ? WHERE id = ?", at, row.id);
  }
  return rows.length;
}

// Retrieval is keyword scoring over the owner's own memories. It is deliberately
// not described as semantic search: no embeddings are used in this build.
export function retrieveRelevant(userId, query, limit = 8) {
  const tokens = String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 2)
    .slice(0, 24);
  if (!tokens.length) return [];

  const { rows } = listMemories(userId, { limit: 500 });
  const scored = rows.map((row) => {
    const title = String(row.title).toLowerCase();
    const content = String(row.content).toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (title.includes(token)) score += 3;
      if (content.includes(token)) score += 1;
    }
    if (row.pinned) score += 2;
    return { row, score };
  })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(Math.max(Number(limit) || 8, 1), 50));

  return scored.map(({ row, score }) => ({ ...row, score, method: 'keyword' }));
}

export function memoryStatus(userId = null) {
  const base = {
    service: 'Memory',
    scopes: MEMORY_SCOPES,
    retrieval: 'keyword scoring over the owner\'s own records (no embeddings)',
    replicated: false,
    externalStore: 'Google Drive replication is not connected in this build',
    secretsStored: false,
  };
  if (!userId) return { ...base, items: 0 };
  const rows = all('SELECT scope, status, COUNT(*) AS n FROM memories WHERE user_id = ? GROUP BY scope, status', userId);
  const totals = { active: 0, archived: 0 };
  const byScope = {};
  for (const row of rows) {
    const count = Number(row.n) || 0;
    totals[row.status] = (totals[row.status] || 0) + count;
    byScope[`${row.status}:${row.scope}`] = count;
  }
  return { ...base, items: totals.active + totals.archived, active: totals.active, archived: totals.archived, byScope };
}

export { redact };
