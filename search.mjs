// UNIVERSAL SEARCH - server-side search over the signed-in account's own data.
//
// This is keyword search (LIKE, case-insensitive) over the records that already
// exist in ULTRON. It never reaches into another user's rows, never claims a
// connected file store, and never invents a result. Sources that are not wired
// up in this build (files, documents, connected accounts) are reported as
// unavailable rather than searched.

import { all, get } from './db.mjs';

const PER_SOURCE = 8;

function escapeLike(value) {
  return String(value).replace(/[%_\\]/g, '\\$&');
}

function snippet(text, query) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  const needle = String(query || '').toLowerCase();
  const index = needle ? lower.indexOf(needle) : -1;
  if (index === -1) return clean.slice(0, 160);
  const start = Math.max(0, index - 60);
  const end = Math.min(clean.length, index + needle.length + 100);
  const prefix = start > 0 ? '\u2026' : '';
  const suffix = end < clean.length ? '\u2026' : '';
  return prefix + clean.slice(start, end) + suffix;
}

function likeParam(query) {
  return `%${escapeLike(query)}%`;
}

function result(type, id, title, body, createdAt, route) {
  return {
    type,
    id,
    title: String(title || '').slice(0, 160),
    snippet: snippet(body, queryForSnippet),
    createdAt: createdAt || null,
    route,
  };
}

// Module-level holder so snippet() can use the active query without threading it
// through every mapper; set per search call.
let queryForSnippet = '';

export function searchAccount(userId, rawQuery, { limit = 40 } = {}) {
  const query = String(rawQuery || '').trim();
  if (!query) return [];
  queryForSnippet = query;
  const pat = likeParam(query);
  const cap = Math.min(Math.max(Number(limit) || 40, 1), 100);
  const per = Math.min(PER_SOURCE, cap);
  const collected = [];

  // Memories (the user's own).
  for (const row of all(
    `SELECT id, title, content, scope, created_at FROM memories
      WHERE user_id = ? AND (title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')
      ORDER BY created_at DESC LIMIT ?`,
    userId, pat, pat, per
  )) {
    collected.push(result('memory', row.id, row.title, `${row.title} ${row.content}`, row.created_at, '#/memory'));
  }

  // Conversations: titles and message bodies.
  const conversationIds = new Set();
  const conversationTitleRows = all(
    `SELECT id, title, updated_at FROM conversations
      WHERE user_id = ? AND title LIKE ? ESCAPE '\\'
      ORDER BY updated_at DESC LIMIT ?`,
    userId, pat, per
  );
  for (const row of conversationTitleRows) {
    conversationIds.add(row.id);
    collected.push(result('conversation', row.id, row.title, row.title, row.updated_at, '#/chat'));
  }
  const messageRows = all(
    `SELECT m.conversation_id AS id, c.title, m.content, m.created_at
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.user_id = ? AND m.content LIKE ? ESCAPE '\\'
      ORDER BY m.created_at DESC LIMIT ?`,
    userId, pat, per
  );
  for (const row of messageRows) {
    if (conversationIds.has(row.id)) continue;
    conversationIds.add(row.id);
    collected.push(result('conversation', row.id, row.title, row.content, row.created_at, '#/chat'));
  }

  // Tasks.
  for (const row of all(
    `SELECT id, title, prompt, result, status, created_at FROM tasks
      WHERE user_id = ? AND (title LIKE ? ESCAPE '\\' OR prompt LIKE ? ESCAPE '\\' OR COALESCE(result,'') LIKE ? ESCAPE '\\')
      ORDER BY created_at DESC LIMIT ?`,
    userId, pat, pat, pat, per
  )) {
    collected.push(result('task', row.id, row.title, `${row.title} ${row.prompt} ${row.result || ''}`, row.created_at, '#/tasks'));
  }

  // Wellbeing entries.
  for (const row of all(
    `SELECT id, title, detail, occurred_at, created_at FROM wellbeing_entries
      WHERE user_id = ? AND (title LIKE ? ESCAPE '\\' OR COALESCE(detail,'') LIKE ? ESCAPE '\\')
      ORDER BY created_at DESC LIMIT ?`,
    userId, pat, pat, per
  )) {
    collected.push(result('wellbeing', row.id, row.title, `${row.title} ${row.detail || ''}`, row.created_at || row.occurred_at, '#/wellbeing'));
  }

  // Finance entries.
  for (const row of all(
    `SELECT id, label, note, category, occurred_at, created_at FROM finance_entries
      WHERE user_id = ? AND (label LIKE ? ESCAPE '\\' OR COALESCE(note,'') LIKE ? ESCAPE '\\' OR COALESCE(category,'') LIKE ? ESCAPE '\\')
      ORDER BY created_at DESC LIMIT ?`,
    userId, pat, pat, pat, per
  )) {
    collected.push(result('finance', row.id, row.label, `${row.label} ${row.note || ''} ${row.category || ''}`, row.created_at || row.occurred_at, '#/finance'));
  }

  // Shopping items.
  for (const row of all(
    `SELECT id, name, note, status, created_at FROM shopping_items
      WHERE user_id = ? AND (name LIKE ? ESCAPE '\\' OR COALESCE(note,'') LIKE ? ESCAPE '\\')
      ORDER BY created_at DESC LIMIT ?`,
    userId, pat, pat, per
  )) {
    collected.push(result('shopping', row.id, row.name, `${row.name} ${row.note || ''}`, row.created_at, '#/shopping'));
  }

  // Devices.
  for (const row of all(
    `SELECT id, name, kind, notes, created_at FROM devices
      WHERE user_id = ? AND (name LIKE ? ESCAPE '\\' OR COALESCE(notes,'') LIKE ? ESCAPE '\\')
      ORDER BY created_at DESC LIMIT ?`,
    userId, pat, pat, per
  )) {
    collected.push(result('device', row.id, row.name, `${row.name} ${row.kind} ${row.notes || ''}`, row.created_at, '#/devices'));
  }

  // System catalogue: agents (shared, read-only).
  for (const row of all(
    `SELECT slug, name, role, capability, division FROM agents
      WHERE name LIKE ? ESCAPE '\\' OR role LIKE ? ESCAPE '\\' OR capability LIKE ? ESCAPE '\\'
      ORDER BY name ASC LIMIT ?`,
    pat, pat, pat, per
  )) {
    collected.push(result('agent', row.slug, row.name, `${row.name} ${row.role} ${row.capability} ${row.division}`, null, '#/agents'));
  }

  // System catalogue: integrations (shared, read-only).
  for (const row of all(
    `SELECT slug, name, category, description FROM integrations
      WHERE name LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\'
      ORDER BY name ASC LIMIT ?`,
    pat, pat, pat, per
  )) {
    collected.push(result('integration', row.slug, row.name, `${row.name} ${row.category} ${row.description}`, null, '#/connections'));
  }

  // Stable ordering: newest user records first, then catalogue entries.
  const userTypes = new Set(['memory', 'conversation', 'task', 'wellbeing', 'finance', 'shopping', 'device']);
  collected.sort((a, b) => {
    const aUser = userTypes.has(a.type) ? 0 : 1;
    const bUser = userTypes.has(b.type) ? 0 : 1;
    if (aUser !== bUser) return aUser - bUser;
    const aTime = a.createdAt ? Date.parse(a.createdAt) : 0;
    const bTime = b.createdAt ? Date.parse(b.createdAt) : 0;
    return bTime - aTime;
  });

  return collected.slice(0, cap);
}
