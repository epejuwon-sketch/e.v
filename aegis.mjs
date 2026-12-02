// AEGIS - the security control plane.
//
// AEGIS has two jobs and does not pretend to a third:
//
//   1. Authorisation. One permission matrix, enforced on the server for every
//      protected operation. Hiding a button is never the control.
//   2. Observation. Every security-relevant event is recorded with a category, a
//      severity and an outcome, so "a risk was detected", "an operation was
//      blocked", "a vulnerability was confirmed" and "an incident was resolved"
//      stay four different facts instead of collapsing into a vague score.
//
// It also keeps the older, narrower safety helpers ARGON relies on: approval
// gating, credential redaction, text hygiene and the login rate limiter.
//
// AEGIS does not run vulnerability scans. When there is nothing to report it says
// so, rather than inventing a number.

import { all, get, run, id, now } from './db.mjs';

// ---------------------------------------------------------------- approvals

// Effects that touch the outside world in a way a person should approve.
const APPROVAL_EFFECTS = new Set(['publish', 'spend', 'delete', 'send']);

export function needsApproval(effect) {
  return APPROVAL_EFFECTS.has(String(effect || '').toLowerCase());
}

// Relative risk of an operation, used to classify audit entries and alerts.
const ACTION_RISK = {
  'auth.login_failed': 'medium',
  'auth.login': 'info',
  'auth.register': 'medium',
  'auth.logout': 'info',
  'auth.session_revoked': 'medium',
  'auth.password_changed': 'high',
  'vault.read': 'high',
  'vault.write': 'high',
  'vault.delete': 'high',
  'vault.rotate': 'high',
  'credential.registered': 'medium',
  'credential.revoked': 'medium',
  'integration.connect_attempt': 'medium',
  'integration.disconnect': 'medium',
  'task.create': 'info',
  'task.cancel': 'info',
  'memory.delete': 'low',
  'memory.cleared': 'medium',
};

export function riskOfAction(action) {
  return ACTION_RISK[String(action || '')] || 'low';
}

// ---------------------------------------------------------------- secrets

const SECRET_PATTERNS = [
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,          // Google API keys
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,           // OpenAI-style keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,      // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,    // GitHub fine-grained tokens
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,    // Slack tokens
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,   // bearer headers
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,  // private keys
];

export function containsSecret(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return SECRET_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

export function redact(value) {
  if (value === null || value === undefined) return value;
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (match) => `${match.slice(0, 4)}…[redacted]`);
  }
  return text;
}

// Text hygiene for anything a model returns that will be rendered as text.
export function cleanText(text, max = 20000) {
  return String(text ?? '').replace(/\u0000/g, '').slice(0, max);
}

// ---------------------------------------------------------------- permissions

// A permission is a verb the server checks. Roles map to permissions; the owner
// has every permission, a member only their own resources.
export const PERMISSIONS = {
  owner: ['*'],
  member: [
    'chat.use',
    'task.create',
    'task.read.own',
    'memory.read.own',
    'memory.write.own',
    'conversation.read.own',
    'conversation.write.own',
    'vault.read.own',
    'vault.write.own',
    'sessions.read.own',
    'sessions.revoke.own',
    'sentinel.manage.own',
    'agents.read',
    'system.health.read',
  ],
};

export const ROLE_CAPABILITIES = {
  owner: 'Full access, including security review, audit across all accounts, system secrets and job control.',
  member: 'Own account only: chat, tasks, memory, conversations, own vault entries, own sessions and own passkeys.',
};

export function permissionsFor(role) {
  return PERMISSIONS[String(role || 'member')] || PERMISSIONS.member;
}

export function can(user, permission) {
  if (!user) return false;
  const granted = permissionsFor(user.role);
  return granted.includes('*') || granted.includes(String(permission));
}

export function requirePermission(user, permission) {
  if (!can(user, permission)) {
    throw Object.assign(
      new Error(`Your account does not have permission to ${String(permission).replaceAll('.', ' ')}.`),
      { status: 403, code: 'FORBIDDEN', permission }
    );
  }
  return user;
}

// ---------------------------------------------------------------- events

export const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'];
export const OUTCOMES = ['detected', 'confirmed', 'blocked', 'allowed', 'resolved'];

const SEVERITY_RANK = { info: 10, low: 20, medium: 30, high: 40, critical: 50 };

export function severityRank(severity) {
  return SEVERITY_RANK[String(severity)] || 0;
}

export function alertConfig() {
  const threshold = String(process.env.ULTRON_SECURITY_ALERT_LEVEL || 'high').toLowerCase();
  return {
    threshold: SEVERITIES.includes(threshold) ? threshold : 'high',
    webhookConfigured: Boolean(process.env.ULTRON_SECURITY_ALERT_WEBHOOK),
    channel: process.env.ULTRON_SECURITY_ALERT_WEBHOOK ? 'webhook (ULTRON_SECURITY_ALERT_WEBHOOK)' : 'none configured',
    note: 'Alerts are recorded with the event. Delivering them elsewhere requires a webhook URL.',
  };
}

function dispatchAlert(event) {
  const config = alertConfig();
  if (!config.webhookConfigured) return false;
  if (severityRank(event.severity) < severityRank(config.threshold)) return false;
  // Fire and forget: a slow alert endpoint must never delay a request.
  fetch(process.env.ULTRON_SECURITY_ALERT_WEBHOOK, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      source: 'ULTRON AEGIS',
      type: event.type,
      severity: event.severity,
      outcome: event.outcome,
      subject: event.subject,
      at: event.createdAt,
    }),
    signal: AbortSignal.timeout(4000),
  }).catch((error) => {
    console.error('[aegis] alert delivery failed:', error?.message || error);
  });
  return true;
}

export function recordSecurityEvent({
  category = 'system', type, severity = 'info', outcome = 'detected',
  userId = null, sessionId = null, subject = null, detail = null,
  ip = null, requestId = null,
}) {
  const cleanSeverity = SEVERITIES.includes(String(severity)) ? String(severity) : 'info';
  const cleanOutcome = OUTCOMES.includes(String(outcome)) ? String(outcome) : 'detected';
  const eventId = id('sec');
  const at = now();
  try {
    run(
      `INSERT INTO security_events
        (id, user_id, session_id, category, type, severity, outcome, subject, detail, ip, request_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      eventId, userId, sessionId, String(category).slice(0, 60), String(type).slice(0, 120),
      cleanSeverity, cleanOutcome, subject === null ? null : String(subject).slice(0, 200),
      detail === null ? null : redact(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 4000),
      ip, requestId, at
    );
  } catch {
    // Security recording must not break an operation that already succeeded.
    return null;
  }
  dispatchAlert({ id: eventId, type, severity: cleanSeverity, outcome: cleanOutcome, subject, createdAt: at });
  return eventId;
}

export function recentSecurityEvents({ limit = 50, severity = null, userId = null, type = null } = {}) {
  const clauses = [];
  const params = [];
  if (severity && SEVERITIES.includes(String(severity))) { clauses.push('severity = ?'); params.push(String(severity)); }
  if (userId) { clauses.push('user_id = ?'); params.push(userId); }
  if (type) { clauses.push('type = ?'); params.push(String(type)); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return all(
    `SELECT * FROM security_events ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    ...params, Math.min(Math.max(Number(limit) || 50, 1), 300), 0
  );
}

export function securitySummary({ userId = null } = {}) {
  const scope = userId ? 'AND user_id = ?' : '';
  const params = userId ? [userId] : [];
  const bySeverity = all(
    `SELECT severity, COUNT(*) AS n FROM security_events WHERE 1=1 ${scope} GROUP BY severity`, ...params
  ).reduce((acc, row) => ({ ...acc, [row.severity]: Number(row.n) }), {});
  const byOutcome = all(
    `SELECT outcome, COUNT(*) AS n FROM security_events WHERE 1=1 ${scope} GROUP BY outcome`, ...params
  ).reduce((acc, row) => ({ ...acc, [row.outcome]: Number(row.n) }), {});
  const unresolved = get(
    `SELECT COUNT(*) AS n FROM security_events
      WHERE outcome IN ('detected', 'confirmed') AND resolved_at IS NULL ${scope}`,
    ...params
  );
  const last = get(
    `SELECT type, severity, outcome, created_at FROM security_events WHERE 1=1 ${scope} ORDER BY created_at DESC LIMIT 1`,
    ...params
  );
  return {
    bySeverity,
    byOutcome,
    unresolved: Number(unresolved?.n) || 0,
    lastEvent: last ? { type: last.type, severity: last.severity, outcome: last.outcome, at: last.created_at } : null,
  };
}

// Real, simple detection over what the system already recorded: repeated failed
// sign-ins from one address, and one account appearing from many addresses.
export function detectLoginAnomaly({ userId = null, ip = null, windowMinutes = 15 } = {}) {
  const since = new Date(Date.now() - windowMinutes * 60 * 1000).toISOString();
  const reasons = [];
  let risk = 'low';

  if (ip) {
    const failures = get(
      "SELECT COUNT(*) AS n FROM security_events WHERE type = 'auth.login_failed' AND ip = ? AND created_at >= ?",
      ip, since
    );
    const count = Number(failures?.n) || 0;
    if (count >= 10) { risk = 'high'; reasons.push(`${count} failed sign-ins from this address in ${windowMinutes} minutes`); }
    else if (count >= 5) { risk = 'medium'; reasons.push(`${count} failed sign-ins from this address in ${windowMinutes} minutes`); }
  }

  if (userId) {
    const addresses = get(
      "SELECT COUNT(DISTINCT ip) AS n FROM security_events WHERE user_id = ? AND type = 'auth.login' AND created_at >= ?",
      userId, since
    );
    const count = Number(addresses?.n) || 0;
    if (count >= 5) { risk = 'high'; reasons.push(`sign-ins from ${count} different addresses in ${windowMinutes} minutes`); }
  }

  if (reasons.length) {
    recordSecurityEvent({
      category: 'aegis',
      type: 'auth.suspicious_activity',
      severity: risk,
      outcome: 'detected',
      userId,
      ip,
      detail: { reasons, windowMinutes },
    });
  }

  return { risk, reasons, windowMinutes };
}

export function openIncident({ title, severity = 'medium', userId = null, detail = null, ip = null, requestId = null }) {
  const eventId = recordSecurityEvent({
    category: 'aegis', type: `incident.${String(title).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 60)}`,
    severity, outcome: 'confirmed', userId, subject: title, detail, ip, requestId,
  });
  return eventId;
}

export function resolveIncident({ eventId, resolvedBy, note = null }) {
  const row = get('SELECT * FROM security_events WHERE id = ?', eventId);
  if (!row) throw Object.assign(new Error('That incident does not exist.'), { status: 404, code: 'NOT_FOUND' });
  if (row.resolved_at) {
    throw Object.assign(new Error('That incident was already resolved.'), { status: 409, code: 'ALREADY_RESOLVED' });
  }
  const at = now();
  run(
    "UPDATE security_events SET outcome = 'resolved', resolved_at = ?, resolved_by = ?, detail = ? WHERE id = ?",
    at, resolvedBy, redact(`${row.detail ? `${row.detail} | ` : ''}resolved: ${note || 'no note'}`).slice(0, 4000), row.id
  );
  return get('SELECT * FROM security_events WHERE id = ?', row.id);
}

export function aegisStatus({ userId = null } = {}) {
  const summary = securitySummary({ userId });
  const policy = {
    serverSideAuthorisation: true,
    approvalEffects: [...APPROVAL_EFFECTS],
    roleCapabilities: ROLE_CAPABILITIES,
    sessionsRevocable: true,
    secretAccessAudited: true,
    passkeyReplayProtection: true,
  };
  return {
    service: 'AEGIS',
    state: 'active',
    scope: userId ? 'this account' : 'all accounts',
    summary,
    policy,
    alerts: alertConfig(),
    integrations: { sentinel: 'connected', vault: 'connected', auditLog: 'connected' },
    note: 'No vulnerability scan has been run in this build. Every finding here is an event the running system actually observed.',
  };
}

// ---------------------------------------------------------------- rate limiting

export class RateLimiter {
  constructor({ limit = 10, windowMs = 15 * 60 * 1000 } = {}) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  take(key) {
    const at = Date.now();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= at) {
      this.hits.set(key, { count: 1, resetAt: at + this.windowMs });
      return { ok: true, remaining: this.limit - 1, retryAfter: 0 };
    }
    entry.count += 1;
    if (entry.count > this.limit) {
      return {
        ok: false,
        remaining: 0,
        retryAfter: Math.max(1, Math.ceil((entry.resetAt - at) / 1000)),
      };
    }
    return { ok: true, remaining: this.limit - entry.count, retryAfter: 0 };
  }

  // A cheap sweep so the map cannot grow without bound.
  sweep() {
    const at = Date.now();
    for (const [key, entry] of this.hits) {
      if (entry.resetAt <= at) this.hits.delete(key);
    }
  }
}
