// CONVERSATIONS - persistent, isolated conversation continuity for NEON.
//
// A conversation belongs to exactly one user. Every read and write states the
// user and is filtered by it, so no id guessing can reach another person's
// history. Context sent to a model is built here, bounded by a character budget,
// and the prompt itself is never written to the model_calls log.

import { all, get, run, id, now } from './db.mjs';

const DEFAULT_TITLE = 'Main';
const TITLE_MAX = 80;

function ownedConversation(userId, conversationId) {
  return get('SELECT * FROM conversations WHERE id = ? AND user_id = ?', conversationId, userId) || null;
}

export function ensureDefaultConversation(userId) {
  const existing = get(
    "SELECT * FROM conversations WHERE user_id = ? AND status = 'active' ORDER BY created_at ASC LIMIT 1",
    userId
  );
  if (existing) {
    // Adopt messages written before conversations existed, without altering them.
    run('UPDATE messages SET conversation_id = ? WHERE user_id = ? AND conversation_id IS NULL', existing.id, userId);
    return existing;
  }

  const conversationId = id('cnv');
  const at = now();
  run(
    `INSERT INTO conversations (id, user_id, title, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', ?, ?)`,
    conversationId, userId, DEFAULT_TITLE, at, at
  );
  run('UPDATE messages SET conversation_id = ? WHERE user_id = ? AND conversation_id IS NULL', conversationId, userId);
  return get('SELECT * FROM conversations WHERE id = ?', conversationId);
}

export function listConversations(userId, { limit = 50, offset = 0, includeArchived = false } = {}) {
  const statusClause = includeArchived ? '' : "AND status = 'active'";
  const rows = all(
    `SELECT c.*, (
        SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id
     ) AS message_count
       FROM conversations c
      WHERE c.user_id = ? ${statusClause}
      ORDER BY COALESCE(c.last_message_at, c.updated_at) DESC
      LIMIT ? OFFSET ?`,
    userId, Math.min(Math.max(Number(limit) || 50, 1), 100), Math.max(Number(offset) || 0, 0)
  );
  const total = get(
    `SELECT COUNT(*) AS n FROM conversations WHERE user_id = ? ${statusClause}`,
    userId
  );
  return {
    rows: rows.map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      summary: row.summary,
      messageCount: Number(row.message_count) || 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastMessageAt: row.last_message_at,
    })),
    total: Number(total?.n) || 0,
  };
}

export function createConversation(userId, { title = 'New conversation' } = {}) {
  const conversationId = id('cnv');
  const at = now();
  run(
    `INSERT INTO conversations (id, user_id, title, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', ?, ?)`,
    conversationId, userId, String(title || 'New conversation').trim().slice(0, TITLE_MAX), at, at
  );
  return ownedConversation(userId, conversationId);
}

export function renameConversation(userId, conversationId, title) {
  const row = ownedConversation(userId, conversationId);
  if (!row) throw Object.assign(new Error('That conversation does not exist.'), { status: 404, code: 'NOT_FOUND' });
  const clean = String(title || '').trim().slice(0, TITLE_MAX);
  if (!clean) throw Object.assign(new Error('A conversation needs a title.'), { status: 400, code: 'MISSING_TITLE' });
  run('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?', clean, now(), row.id);
  return ownedConversation(userId, row.id);
}

export function archiveConversation(userId, conversationId) {
  const row = ownedConversation(userId, conversationId);
  if (!row) throw Object.assign(new Error('That conversation does not exist.'), { status: 404, code: 'NOT_FOUND' });
  run("UPDATE conversations SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?", now(), now(), row.id);
  return { id: row.id, archived: true };
}

// Deletion removes the messages that belong to it and the conversation itself,
// inside one transaction, so a failure cannot leave orphaned history.
export function deleteConversation(userId, conversationId) {
  const row = ownedConversation(userId, conversationId);
  if (!row) throw Object.assign(new Error('That conversation does not exist.'), { status: 404, code: 'NOT_FOUND' });
  const active = get("SELECT COUNT(*) AS n FROM conversations WHERE user_id = ? AND status = 'active'", userId);
  if (Number(active?.n) <= 1) {
    throw Object.assign(
      new Error('Keep at least one conversation. Clear it instead of deleting it.'),
      { status: 409, code: 'LAST_CONVERSATION' }
    );
  }
  const database = run; // clarity only; statements share the same connection
  void database;
  run('BEGIN IMMEDIATE');
  try {
    run('DELETE FROM messages WHERE conversation_id = ? AND user_id = ?', row.id, userId);
    run('DELETE FROM conversations WHERE id = ? AND user_id = ?', row.id, userId);
    run('COMMIT');
  } catch (error) {
    try { run('ROLLBACK'); } catch { /* already rolled back */ }
    throw error;
  }
  return { id: row.id, deleted: true };
}

export function listMessages(userId, conversationId, { limit = 100, before = null } = {}) {
  const row = ownedConversation(userId, conversationId);
  if (!row) throw Object.assign(new Error('That conversation does not exist.'), { status: 404, code: 'NOT_FOUND' });
  const params = [row.id];
  let clause = '';
  if (before) {
    clause = 'AND created_at < ?';
    params.push(String(before));
  }
  const messages = all(
    `SELECT id, role, content, created_at FROM messages
      WHERE conversation_id = ? ${clause} ORDER BY created_at DESC LIMIT ?`,
    ...params, Math.min(Math.max(Number(limit) || 100, 1), 500)
  ).reverse();
  return messages;
}

export function appendMessage({ userId, conversationId, role, content }) {
  const row = ownedConversation(userId, conversationId);
  if (!row) throw Object.assign(new Error('That conversation does not exist.'), { status: 404, code: 'NOT_FOUND' });
  const at = new Date().toISOString();
  const messageId = id('msg');
  run(
    'INSERT INTO messages (id, user_id, role, content, conversation_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    messageId, userId, role === 'assistant' ? 'assistant' : 'user', String(content).slice(0, 20000), row.id, at
  );
  run(
    'UPDATE conversations SET last_message_at = ?, updated_at = ? WHERE id = ?',
    at, at, row.id
  );
  if (row.title === DEFAULT_TITLE || row.title === 'New conversation') {
    const first = role === 'user' ? String(content).replace(/\s+/g, ' ').trim().slice(0, 60) : null;
    if (first) run('UPDATE conversations SET title = ? WHERE id = ?', first, row.id);
  }
  return get('SELECT id, role, content, created_at FROM messages WHERE id = ?', messageId);
}

// The bounded context NEON is allowed to see. Newest messages win when the budget
// is reached; the system prompt always stays short and separate.
export function contextWindow(userId, conversationId, { maxMessages = 24, maxChars = 12000 } = {}) {
  const messages = listMessages(userId, conversationId, { limit: maxMessages });
  const kept = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (used + message.content.length > maxChars && kept.length > 0) break;
    kept.unshift(message);
    used += message.content.length;
  }
  return { messages: kept, chars: used };
}

export function conversationStatus(userId) {
  const total = get('SELECT COUNT(*) AS n FROM conversations WHERE user_id = ?', userId);
  const active = get(
    "SELECT COUNT(*) AS n FROM conversations WHERE user_id = ? AND status = 'active'", userId
  );
  const newest = get(
    'SELECT title, last_message_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1', userId
  );
  return {
    service: 'Conversations',
    total: Number(total?.n) || 0,
    active: Number(active?.n) || 0,
    newest: newest ? { title: newest.title, lastMessageAt: newest.last_message_at } : null,
    isolatedPerUser: true,
    summarisation: 'not implemented (no model summaries are generated in this build)',
  };
}
