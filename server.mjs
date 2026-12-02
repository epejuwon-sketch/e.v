// ULTRON OS - HTTP server.
//
// Zero dependencies. Node >= 22.5 for node:sqlite.
//
// Run:  GEMINI_API_KEY=... node server.mjs
// Open: http://localhost:8787
//
// Response contract (documented in docs/API.md):
//   success  the resource, shaped as the screen needs it;
//   failure  { error: { code, message, requestId, ...detail } } with a real status.
// Every request carries an x-request-id, echoed back and written to the log. The
// same routes are reachable under /api/v1/ so a client can pin a version.

import http from 'node:http';
import path from 'node:path';
import { createReadStream, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

import * as db from './db.mjs';
import * as registry from './registry.mjs';
import * as neon from './neon.mjs';
import * as argon from './argon.mjs';
import * as pages from './pages.mjs';
import * as vault from './vault.mjs';
import * as sentinel from './sentinel.mjs';
import * as memory from './memory.mjs';
import * as conversations from './conversations.mjs';
import * as jobs from './jobs.mjs';
import * as health from './health.mjs';
import * as agentspec from './agentspec.mjs';
import * as workspaces from './workspaces.mjs';
import * as news from './news.mjs';
import * as market from './market.mjs';
import * as integrations from './integrations.mjs';
import * as cards from './cards.mjs';
import * as prayer from './prayer.mjs';
import * as search from './search.mjs';
import * as briefing from './briefing.mjs';
import * as jarvis from './jarvis.mjs';
import * as aegis from './aegis.mjs';
import { RateLimiter, redact } from './aegis.mjs';
import { log, newRequestId } from './logging.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const SESSION_COOKIE = 'ultron_session';
const SESSION_DAYS = 30;
const MAX_BODY = 1_000_000;
const MAX_CHAT_BODY = 12_000_000; // room for a few attached images
const STARTED_AT = Date.now();

// ---------------------------------------------------------------- helpers

class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const fail = (status, code, message, extra) => { throw new HttpError(status, code, message, extra); };

function sendJson(res, status, payload, extraHeaders = {}, requestId = null) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...(requestId ? { 'x-request-id': requestId } : {}),
    ...extraHeaders,
  });
  res.end(body);
}

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // A malformed cookie must not take the request down.
      out[key] = '';
    }
  }
  return out;
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, 'BODY_TOO_LARGE', 'That request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        const parsed = JSON.parse(text);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new HttpError(400, 'BAD_JSON', 'That request was not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function requestOrigin(req) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto || (req.socket.encrypted ? 'https' : 'http');
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const host = forwardedHost || String(req.headers.host || 'localhost');
  return `${proto}://${host}`;
}

function requestHost(req) {
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  return forwardedHost || String(req.headers.host || 'localhost');
}

function paginate(query = {}, { defaultLimit = 50, maxLimit = 200 } = {}) {
  const limit = Math.min(Math.max(Number(query.limit) || defaultLimit, 1), maxLimit);
  const offset = Math.max(Number(query.offset) || 0, 0);
  return { limit, offset, page: Math.floor(offset / limit) + 1 };
}

// ---------------------------------------------------------------- auth

function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { hash, salt };
}

function verifyPassword(password, salt, expected) {
  try {
    const actual = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
    const stored = Buffer.from(expected, 'hex');
    if (stored.length !== actual.length) return false;
    return timingSafeEqual(actual, stored);
  } catch {
    return false;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Scopes every read and write to the signed-in user.
function requireUser(ctx) {
  if (!ctx.user) fail(401, 'SIGNED_OUT', 'Please sign in first.');
  return ctx.user;
}

function requirePermission(ctx, permission) {
  return aegis.requirePermission(requireUser(ctx), permission);
}

function canSeeAll(user) {
  return aegis.can(user, 'security.read.all');
}

// A session is live only when it exists, is unrevoked, is unexpired and its user
// is not disabled. last_seen_at is written at most every few minutes so a busy
// session does not turn every read into a write.
const lastTouch = new Map();

function sessionFor(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const sessionId = cookies[SESSION_COOKIE];
  if (!sessionId) return null;
  const row = db.get(
    `SELECT s.id AS session_id, s.expires_at, s.revoked_at, s.created_at AS session_created_at,
            u.id, u.email, u.role, u.created_at, u.email_verified, u.disabled_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?`,
    sessionId
  );
  if (!row) return null;
  if (row.revoked_at) return null;
  if (row.disabled_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.run('DELETE FROM sessions WHERE id = ?', sessionId);
    return null;
  }

  const nowMs = Date.now();
  if (nowMs - (lastTouch.get(sessionId) || 0) > 5 * 60 * 1000) {
    lastTouch.set(sessionId, nowMs);
    try {
      db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', db.now(), sessionId);
    } catch { /* activity tracking must not fail a request */ }
  }

  return {
    sessionId: row.session_id,
    id: row.id,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
    emailVerified: Boolean(row.email_verified),
    sessionCreatedAt: row.session_created_at,
  };
}

function createSession(userId, userAgent, { ip = null, label = null } = {}) {
  const sessionId = randomBytes(32).toString('hex');
  const created = new Date();
  const expires = new Date(created.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  db.run(
    `INSERT INTO sessions (id, user_id, created_at, expires_at, user_agent, ip, label, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    sessionId, userId, created.toISOString(), expires.toISOString(),
    String(userAgent || '').slice(0, 200), ip ? String(ip).slice(0, 80) : null,
    label ? String(label).slice(0, 80) : null, created.toISOString()
  );
  return { sessionId, expires };
}

function sessionCookie(sessionId, expires, secure) {
  const parts = [
    `${SESSION_COOKIE}=${sessionId}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor((expires.getTime() - Date.now()) / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function clearCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax`;
}

function secureCookie(req) {
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function sessionView(row, currentSessionId) {
  return {
    id: row.id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastSeenAt: row.last_seen_at,
    ip: row.ip,
    label: row.label,
    userAgent: row.user_agent,
    revokedAt: row.revoked_at,
    current: row.id === currentSessionId,
  };
}

function revokeSession({ sessionId, userId = null }) {
  const row = userId
    ? db.get('SELECT * FROM sessions WHERE id = ? AND user_id = ?', sessionId, userId)
    : db.get('SELECT * FROM sessions WHERE id = ?', sessionId);
  if (!row) return null;
  db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', db.now(), row.id);
  return row;
}

// ---------------------------------------------------------------- router

const routes = [];
function route(method, pattern, handler, options = {}) {
  const keys = [];
  const regex = new RegExp(
    '^' + pattern.replace(/:[A-Za-z_]+/g, (match) => {
      keys.push(match.slice(1));
      return '([^/]+)';
    }) + '$'
  );
  routes.push({ method, regex, keys, handler, ...options });
}

const authLimiter = new RateLimiter({ limit: 12, windowMs: 15 * 60 * 1000 });
const chatLimiter = new RateLimiter({ limit: 40, windowMs: 5 * 60 * 1000 });
const passkeyLimiter = new RateLimiter({ limit: 30, windowMs: 5 * 60 * 1000 });
const vaultLimiter = new RateLimiter({ limit: 60, windowMs: 5 * 60 * 1000 });

// ---- auth routes

route('POST', '/api/auth/register', async (ctx) => {
  const limit = authLimiter.take(`register:${ctx.ip}`);
  if (!limit.ok) {
    aegis.recordSecurityEvent({
      category: 'auth', type: 'auth.rate_limited', severity: 'medium', outcome: 'blocked',
      detail: { endpoint: 'register' }, ip: ctx.ip, requestId: ctx.requestId,
    });
    fail(429, 'RATE_LIMITED', 'Too many attempts. Try again in a few minutes.', { retryAfter: limit.retryAfter });
  }

  const email = String(ctx.body.email || '').trim().toLowerCase();
  const password = String(ctx.body.password || '');
  const inviteCode = String(ctx.body.inviteCode || '').trim();

  if (!EMAIL_RE.test(email)) fail(400, 'BAD_EMAIL', 'That email address does not look right.');
  if (password.length < 10) fail(400, 'WEAK_PASSWORD', 'Use at least 10 characters for the password.');
  if (password.length > 200) fail(400, 'PASSWORD_TOO_LONG', 'Keep the password under 200 characters.');
  if (db.get('SELECT id FROM users WHERE email = ?', email)) {
    fail(409, 'EMAIL_TAKEN', 'An account with that email already exists.');
  }

  const userCount = db.count('SELECT COUNT(*) AS n FROM users');
  let role = 'member';
  if (userCount === 0) {
    role = 'owner';
  } else {
    const required = process.env.ULTRON_INVITE_CODE;
    if (!required) {
      fail(403, 'REGISTRATION_CLOSED', 'Registration is closed. The owner must set ULTRON_INVITE_CODE to invite people.');
    }
    if (inviteCode !== required) fail(403, 'BAD_INVITE', 'That invite code is not correct.');
  }

  const { hash, salt } = hashPassword(password);
  const userId = db.id('usr');
  const at = db.now();
  db.tx(() => {
    db.run(
      'INSERT INTO users (id, email, password_hash, salt, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      userId, email, hash, salt, role, at
    );
    db.run('UPDATE users SET last_login_at = ? WHERE id = ?', at, userId);
  });

  const { sessionId, expires } = createSession(userId, ctx.req.headers['user-agent'], { ip: ctx.ip, label: 'Password' });
  db.audit({ userId, action: 'auth.register', subject: email, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'auth', type: 'auth.register', severity: 'medium', outcome: 'allowed',
    userId, sessionId, subject: email, detail: { role }, ip: ctx.ip, requestId: ctx.requestId,
  });

  return {
    status: 201,
    body: { user: { id: userId, email, role, emailVerified: false }, firstUser: role === 'owner', sessionId },
    headers: { 'set-cookie': sessionCookie(sessionId, expires, secureCookie(ctx.req)) },
  };
});

route('POST', '/api/auth/login', async (ctx) => {
  const limit = authLimiter.take(`login:${ctx.ip}`);
  if (!limit.ok) {
    aegis.recordSecurityEvent({
      category: 'auth', type: 'auth.rate_limited', severity: 'medium', outcome: 'blocked',
      detail: { endpoint: 'login' }, ip: ctx.ip, requestId: ctx.requestId,
    });
    fail(429, 'RATE_LIMITED', 'Too many attempts. Try again in a few minutes.', { retryAfter: limit.retryAfter });
  }

  const email = String(ctx.body.email || '').trim().toLowerCase();
  const password = String(ctx.body.password || '');
  const row = db.get('SELECT * FROM users WHERE email = ?', email);
  const disabled = Boolean(row?.disabled_at);

  // Same answer whether the account is missing, disabled or the password is wrong,
  // but every outcome is recorded for AEGIS.
  if (!row || disabled || !verifyPassword(password, row.salt, row.password_hash)) {
    db.audit({ action: 'auth.login_failed', subject: email, ip: ctx.ip });
    aegis.recordSecurityEvent({
      category: 'auth', type: 'auth.login_failed', severity: 'medium', outcome: 'blocked',
      userId: row?.id || null, subject: email, ip: ctx.ip, requestId: ctx.requestId,
    });
    aegis.detectLoginAnomaly({ userId: row?.id || null, ip: ctx.ip });
    fail(401, 'BAD_CREDENTIALS', 'That email and password do not match an account.');
  }

  const { sessionId, expires } = createSession(row.id, ctx.req.headers['user-agent'], { ip: ctx.ip, label: 'Password' });
  db.run('UPDATE users SET last_login_at = ? WHERE id = ?', db.now(), row.id);
  db.audit({ userId: row.id, action: 'auth.login', subject: email, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'auth', type: 'auth.login', severity: 'info', outcome: 'allowed',
    userId: row.id, sessionId, ip: ctx.ip, requestId: ctx.requestId,
  });
  aegis.detectLoginAnomaly({ userId: row.id, ip: ctx.ip });

  return {
    body: { user: { id: row.id, email: row.email, role: row.role, emailVerified: Boolean(row.email_verified) }, sessionId },
    headers: { 'set-cookie': sessionCookie(sessionId, expires, secureCookie(ctx.req)) },
  };
});

route('POST', '/api/auth/logout', async (ctx) => {
  if (ctx.user) {
    db.run('DELETE FROM sessions WHERE id = ?', ctx.user.sessionId);
    db.audit({ userId: ctx.user.id, action: 'auth.logout', ip: ctx.ip });
    aegis.recordSecurityEvent({
      category: 'auth', type: 'auth.logout', severity: 'info', outcome: 'allowed',
      userId: ctx.user.id, sessionId: ctx.user.sessionId, ip: ctx.ip, requestId: ctx.requestId,
    });
  }
  return { body: { ok: true }, headers: { 'set-cookie': clearCookie() } };
});

route('POST', '/api/auth/logout-all', async (ctx) => {
  const user = requireUser(ctx);
  const count = db.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', db.now(), user.id);
  db.audit({ userId: user.id, action: 'auth.logout_all', meta: { sessions: Number(count.changes) }, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'auth', type: 'auth.sessions_revoked_all', severity: 'medium', outcome: 'allowed',
    userId: user.id, detail: { sessions: Number(count.changes) }, ip: ctx.ip, requestId: ctx.requestId,
  });
  return { body: { ok: true, revoked: Number(count.changes) }, headers: { 'set-cookie': clearCookie() } };
});

route('GET', '/api/auth/sessions', async (ctx) => {
  const user = requirePermission(ctx, 'sessions.read.own');
  const scopeAll = aegis.can(user, 'sessions.revoke.any') && String(ctx.query.scope || '') === 'all';
  const rows = scopeAll
    ? db.all('SELECT * FROM sessions WHERE revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 100', db.now())
    : db.all(
      'SELECT * FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 100',
      user.id, db.now()
    );
  return {
    body: {
      sessions: rows.map((row) => sessionView(row, ctx.user.sessionId)),
      scope: scopeAll ? 'all' : 'own',
    },
  };
});

route('DELETE', '/api/auth/sessions/:id', async (ctx) => {
  const user = requirePermission(ctx, 'sessions.revoke.own');
  const target = db.get('SELECT * FROM sessions WHERE id = ?', ctx.params.id);
  if (!target) fail(404, 'NOT_FOUND', 'That session does not exist.');
  if (target.user_id !== user.id && !aegis.can(user, 'sessions.revoke.any')) {
    fail(404, 'NOT_FOUND', 'That session does not exist.');
  }
  revokeSession({ sessionId: target.id });
  db.audit({ userId: user.id, action: 'auth.session_revoked', subject: target.id, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'auth', type: 'auth.session_revoked', severity: 'medium', outcome: 'allowed',
    userId: user.id, sessionId: target.id, ip: ctx.ip, requestId: ctx.requestId,
  });
  const headers = target.id === ctx.user.sessionId ? { 'set-cookie': clearCookie() } : {};
  return { body: { ok: true, revoked: target.id }, headers };
});

route('POST', '/api/auth/password', async (ctx) => {
  const user = requireUser(ctx);
  db.get('SELECT * FROM users WHERE id = ?', user.id);
  const current = String(ctx.body.currentPassword || '');
  const next = String(ctx.body.newPassword || '');
  if (next.length < 10) fail(400, 'WEAK_PASSWORD', 'Use at least 10 characters for the new password.');
  if (next.length > 200) fail(400, 'PASSWORD_TOO_LONG', 'Keep the password under 200 characters.');
  const row = db.get('SELECT * FROM users WHERE id = ?', user.id);
  if (!row || !verifyPassword(current, row.salt, row.password_hash)) {
    aegis.recordSecurityEvent({
      category: 'auth', type: 'auth.password_change_failed', severity: 'high', outcome: 'blocked',
      userId: user.id, ip: ctx.ip, requestId: ctx.requestId,
    });
    fail(401, 'BAD_CREDENTIALS', 'The current password is not correct.');
  }

  const { hash, salt } = hashPassword(next);
  db.tx(() => {
    db.run('UPDATE users SET password_hash = ?, salt = ? WHERE id = ?', hash, salt, user.id);
    // Any other signed-in device is signed out; the current one survives.
    db.run(
      'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL',
      db.now(), user.id, user.sessionId
    );
  });
  db.audit({ userId: user.id, action: 'auth.password_changed', ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'auth', type: 'auth.password_changed', severity: 'high', outcome: 'allowed',
    userId: user.id, ip: ctx.ip, requestId: ctx.requestId,
  });
  return { body: { ok: true, note: 'Other sessions were signed out.' } };
});

route('GET', '/api/me', async (ctx) => ({
  body: {
    user: ctx.user
      ? {
        id: ctx.user.id,
        email: ctx.user.email,
        role: ctx.user.role,
        emailVerified: ctx.user.emailVerified,
        permissions: aegis.permissionsFor(ctx.user.role),
      }
      : null,
    session: ctx.user ? { id: ctx.user.sessionId, createdAt: ctx.user.sessionCreatedAt } : null,
    registrationOpen: db.count('SELECT COUNT(*) AS n FROM users') === 0 || Boolean(process.env.ULTRON_INVITE_CODE),
    capabilities: {
      emailVerification: 'not implemented (no mail provider configured)',
      passkeys: capabilitySummary(),
    },
  },
}));

function capabilitySummary() {
  const capability = sentinel.capability();
  return {
    serverVerification: capability.serverVerification,
    realDeviceCeremony: capability.realDeviceCeremony,
    credentials: capability.credentials,
  };
}

// ---- agents + integrations

route('GET', '/api/agents', async (ctx) => {
  const agents = agentspec.listAgentSpecs(ctx.user ? ctx.user.id : null);
  return {
    body: {
      agents,
      divisions: [...new Set(agents.map((agent) => agent.divisionLabel))],
      summary: agentspec.catalogueSummary(ctx.user ? ctx.user.id : null),
      honesty: 'A listed agent is registered, not running. Status reflects evidence for this account: BLOCKED means a dependency is missing, EXECUTION TESTED means a verified run was recorded.',
    },
  };
});

route('GET', '/api/agents/:slug', async (ctx) => {
  const user = requireUser(ctx);
  const workspace = agentspec.agentWorkspace(user.id, ctx.params.slug);
  if (!workspace) fail(404, 'NO_AGENT', 'No agent has that identifier.');
  return { body: { agent: workspace } };
});

route('POST', '/api/agents/:slug/tasks', async (ctx) => {
  const user = requirePermission(ctx, 'task.create');
  const spec = agentspec.getSpec(ctx.params.slug);
  if (!spec) fail(404, 'NO_AGENT', 'No agent has that identifier.');
  const workspace = agentspec.agentWorkspace(user.id, spec.slug);
  if (!workspace.available) {
    fail(409, 'AGENT_BLOCKED', workspace.statusDetail, { agent: spec.slug, status: workspace.status });
  }
  const prompt = String(ctx.body.prompt || '').trim();
  if (!prompt) fail(400, 'EMPTY_TASK', 'Describe what this agent should do.');
  if (prompt.length > 8000) fail(400, 'TASK_TOO_LONG', 'Keep the request under 8,000 characters.');
  const task = await argon.createTask({ userId: user.id, prompt, agentSlug: spec.slug });
  db.audit({ userId: user.id, action: 'agent.task', subject: spec.slug, meta: { taskId: task.id }, ip: ctx.ip });
  return { status: 201, body: { task, agent: { id: spec.id, slug: spec.slug, name: spec.name } } };
});

route('GET', '/api/integrations', async (ctx) => {
  const user = requireUser(ctx);
  const connections = new Map(integrations.listForUser(user.id).map((row) => [row.slug, row]));
  const catalogue = registry.listIntegrations().map((item) => {
    const spec = integrations.publicSpec(item.slug);
    const connection = connections.get(item.slug) || null;
    return {
      ...item,
      // The catalogue row is not the connection. `status` here describes this
      // account: connected only when the provider verified a credential.
      catalogueStatus: item.status,
      status: connection ? connection.status : 'registered',
      auth: {
        method: spec.method,
        scopes: spec.scopes,
        docsUrl: spec.docsUrl,
        oauthConfigured: spec.oauthConfigured,
        verification: spec.verification,
      },
      connection,
    };
  });
  return {
    body: {
      integrations: catalogue,
      summary: {
        total: catalogue.length,
        live: catalogue.filter((item) => item.connection?.status === 'connected' && item.connection.verified).length,
        configured: catalogue.filter((item) => item.connection && item.connection.status !== 'connected').length,
        oauth: catalogue.filter((item) => item.auth.method === 'oauth').length,
        apiKey: catalogue.filter((item) => item.auth.method === 'api_key').length,
      },
      honesty: 'The catalogue lists what can be connected. Only a connection the provider itself confirmed reports connected.',
    },
  };
});

route('GET', '/api/integrations/:slug', async (ctx) => {
  const user = requireUser(ctx);
  const spec = integrations.publicSpec(ctx.params.slug);
  return {
    body: {
      integration: spec,
      connection: integrations.connectionFor(user.id, ctx.params.slug),
      honesty: 'A catalogue entry is not a connection. This page describes how to connect and what is missing.',
    },
  };
});

route('POST', '/api/integrations/:slug/connect', async (ctx) => {
  const user = requirePermission(ctx, 'vault.write.own');
  const slug = ctx.params.slug;
  const spec = integrations.specFor(slug);
  db.audit({ userId: user.id, action: 'integration.connect_attempt', subject: slug, ip: ctx.ip });

  if (spec.method === 'api_key') {
    fail(
      400,
      'NEEDS_CREDENTIAL',
      `${spec.name} uses an API key, not OAuth. Paste the key issued at ${spec.whereToGetKey}. It is encrypted by VAULT before it is stored.`,
      { method: 'api_key', slug }
    );
  }

  const result = integrations.startOAuth({
    userId: user.id,
    slug,
    origin: requestOrigin(ctx.req),
    shop: ctx.body.shop,
  });
  aegis.recordSecurityEvent({
    category: 'integration', type: 'integration.oauth_started', severity: 'medium', outcome: 'allowed',
    userId: user.id, subject: slug, ip: ctx.ip, requestId: ctx.requestId,
  });
  return { body: result };
});

route('GET', '/api/integrations/oauth/callback', async (ctx) => {
  try {
    const result = await integrations.handleOAuthCallback({
      code: ctx.query.code,
      state: ctx.query.state,
      error: ctx.query.error,
      errorDescription: ctx.query.error_description,
      origin: requestOrigin(ctx.req),
    });
    db.audit({ userId: ctx.user?.id || null, action: 'integration.oauth_callback', subject: result.slug, ip: ctx.ip });
    return {
      status: 303,
      headers: { location: `/?integration=${encodeURIComponent(result.slug)}&status=${result.verified ? 'connected' : 'configured'}` },
      body: { ok: true, ...result },
    };
  } catch (error) {
    if (error.status && error.status < 500) {
      const slug = String(ctx.query.state || '').slice(0, 8);
      return {
        status: 303,
        headers: { location: `/?integration_error=${encodeURIComponent(error.code || 'OAUTH_FAILED')}&state=${encodeURIComponent(slug)}` },
        body: { ok: false, code: error.code, message: error.message },
      };
    }
    throw error;
  }
});

route('POST', '/api/integrations/:slug/credentials', async (ctx) => {
  const user = requirePermission(ctx, 'vault.write.own');
  const limit = vaultLimiter.take(`integration:${user.id}`);
  if (!limit.ok) fail(429, 'RATE_LIMITED', 'Too many connection attempts. Try again shortly.');
  const result = await integrations.connectApiKey({
    userId: user.id, slug: ctx.params.slug, apiKey: ctx.body.apiKey, ip: ctx.ip, requestId: ctx.requestId,
  });
  db.audit({ userId: user.id, action: 'integration.credential_stored', subject: ctx.params.slug, meta: { method: 'api_key' }, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'integration', type: 'integration.credential_stored', severity: 'high', outcome: 'allowed',
    userId: user.id, subject: ctx.params.slug, detail: { verified: result.verified }, ip: ctx.ip, requestId: ctx.requestId,
  });
  return { status: 201, body: result };
});

route('POST', '/api/integrations/:slug/revalidate', async (ctx) => {
  const user = requirePermission(ctx, 'vault.write.own');
  const result = await integrations.revalidate({ userId: user.id, slug: ctx.params.slug, ip: ctx.ip, requestId: ctx.requestId });
  db.audit({ userId: user.id, action: 'integration.revalidate', subject: ctx.params.slug, meta: { verified: result.verified }, ip: ctx.ip });
  return { body: result };
});

route('POST', '/api/integrations/:slug/disconnect', async (ctx) => {
  const user = requireUser(ctx);
  const result = integrations.disconnect({ userId: user.id, slug: ctx.params.slug });
  db.audit({ userId: user.id, action: 'integration.disconnect', subject: ctx.params.slug, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'integration', type: 'integration.disconnect', severity: 'medium', outcome: 'allowed',
    userId: user.id, subject: ctx.params.slug, ip: ctx.ip, requestId: ctx.requestId,
  });
  return { body: { ok: true, ...result } };
});

// ---- memory

route('GET', '/api/memories', async (ctx) => {
  const user = requirePermission(ctx, 'memory.read.own');
  const { limit, offset } = paginate(ctx.query, { defaultLimit: 100, maxLimit: 500 });
  const { rows, total } = memory.listMemories(user.id, {
    scope: ctx.query.scope || null,
    status: ctx.query.status || 'active',
    sort: ctx.query.sort || 'recent',
    limit,
    offset,
  });
  return {
    body: {
      memories: rows,
      total,
      pagination: { limit, offset, page: Math.floor(offset / limit) + 1 },
      storage: {
        location: 'This server, in the ULTRON database file',
        replicated: false,
        note: 'Memory is local to this deployment. Google Drive replication is not wired up in this build.',
      },
    },
  };
});

route('POST', '/api/memories', async (ctx) => {
  const user = requirePermission(ctx, 'memory.write.own');
  const row = memory.createMemory({
    userId: user.id,
    title: ctx.body.title,
    content: ctx.body.content,
    kind: ctx.body.kind,
    scope: ctx.body.scope,
    source: 'you',
    expiresAt: ctx.body.expiresAt || null,
    pinned: Boolean(ctx.body.pinned),
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  db.audit({ userId: user.id, action: 'memory.create', subject: row.title, meta: { scope: row.scope }, ip: ctx.ip });
  return { status: 201, body: { memory: row } };
});

route('PATCH', '/api/memories/:id', async (ctx) => {
  const user = requirePermission(ctx, 'memory.write.own');
  const row = memory.updateMemory({
    userId: user.id,
    memoryId: ctx.params.id,
    title: ctx.body.title,
    content: ctx.body.content,
    scope: ctx.body.scope,
    pinned: ctx.body.pinned,
    status: ctx.body.status,
    expiresAt: ctx.body.expiresAt,
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  db.audit({ userId: user.id, action: 'memory.update', subject: row.id, ip: ctx.ip });
  return { body: { memory: row } };
});

route('DELETE', '/api/memories/:id', async (ctx) => {
  const user = requirePermission(ctx, 'memory.write.own');
  const deleted = memory.deleteMemory({
    userId: user.id, memoryId: ctx.params.id, ip: ctx.ip, requestId: ctx.requestId,
  });
  if (!deleted) fail(404, 'NOT_FOUND', 'That memory does not exist.');
  db.audit({ userId: user.id, action: 'memory.delete', subject: ctx.params.id, ip: ctx.ip });
  return { body: { ok: true } };
});

route('DELETE', '/api/memories', async (ctx) => {
  const user = requirePermission(ctx, 'memory.write.own');
  const deleted = memory.deleteAllMemories(user.id, { ip: ctx.ip, requestId: ctx.requestId });
  db.audit({ userId: user.id, action: 'memory.clear', meta: { deleted }, ip: ctx.ip });
  return { body: { ok: true, deleted } };
});

// ---- search

route('GET', '/api/search', async (ctx) => {
  const user = requireUser(ctx);
  const query = String(ctx.query?.q || '').trim();
  const { limit } = paginate(ctx.query, { defaultLimit: 40, maxLimit: 100 });
  const results = query ? search.searchAccount(user.id, query, { limit }) : [];
  return {
    body: {
      query,
      results,
      total: results.length,
      sources: ['memory', 'conversations', 'tasks', 'wellbeing', 'finance', 'shopping', 'devices', 'agents', 'integrations'],
      unavailable: ['files', 'documents', 'connected-accounts'],
      note: 'Keyword search over records stored in this ULTRON instance. Files, documents and connected accounts are not wired up in this build.',
    },
  };
});

// ---- morning briefing

route('GET', '/api/briefing', async (ctx) => {
  const user = requireUser(ctx);
  const lat = ctx.query.lat;
  const lon = ctx.query.lon;
  const result = await briefing.buildBriefing(user.id, { lat, lon });
  db.audit({ userId: user.id, action: 'briefing.generate', subject: user.id, ip: ctx.ip });
  return { body: result };
});

route('GET', '/api/morning-briefing', async (ctx) => {
  const user = requireUser(ctx);
  const result = await briefing.buildBriefing(user.id, { lat: ctx.query.lat, lon: ctx.query.lon });
  return { body: result };
});

// ---- jarvis / ultron connectivity

route('GET', '/api/jarvis/connection', async (ctx) => {
  const user = requireUser(ctx);
  return { body: jarvis.connectionStatus(user.id) };
});

route('GET', '/api/jarvis/agents', async (ctx) => {
  const user = requireUser(ctx);
  return { body: { agents: jarvis.discoverAgents(), total: jarvis.discoverAgents().length } };
});

route('GET', '/api/jarvis/modules', async (ctx) => {
  const user = requireUser(ctx);
  const status = jarvis.connectionStatus(user.id);
  return { body: { modules: status.modules } };
});

route('POST', '/api/jarvis/command', async (ctx) => {
  const user = requireUser(ctx);
  const command = String(ctx.body?.command || ctx.body?.prompt || '').trim();
  const agentSlug = ctx.body?.agentSlug ? String(ctx.body.agentSlug).trim() : null;
  const result = await jarvis.routeCommand(user.id, command, { agentSlug });
  db.audit({ userId: user.id, action: 'jarvis.command', subject: result.taskId, meta: { command: command.slice(0, 200) }, ip: ctx.ip });
  return { status: 201, body: result };
});

route('POST', '/api/jarvis/select-agent', async (ctx) => {
  const user = requireUser(ctx);
  const command = String(ctx.body?.command || '').trim();
  return { body: jarvis.selectAgent(command) };
});

// ---- conversations

route('GET', '/api/conversations', async (ctx) => {
  const user = requirePermission(ctx, 'conversation.read.own');
  const { limit, offset } = paginate(ctx.query, { defaultLimit: 50, maxLimit: 100 });
  const { rows, total } = conversations.listConversations(user.id, {
    limit, offset, includeArchived: ctx.query.includeArchived === '1',
  });
  return { body: { conversations: rows, total, pagination: { limit, offset } } };
});

route('POST', '/api/conversations', async (ctx) => {
  const user = requirePermission(ctx, 'conversation.write.own');
  const row = conversations.createConversation(user.id, { title: ctx.body.title });
  return { status: 201, body: { conversation: { ...row, messageCount: 0 } } };
});

route('GET', '/api/conversations/:id/messages', async (ctx) => {
  const user = requirePermission(ctx, 'conversation.read.own');
  const { limit } = paginate(ctx.query, { defaultLimit: 100, maxLimit: 500 });
  const messages = conversations.listMessages(user.id, ctx.params.id, { limit, before: ctx.query.before || null });
  return { body: { messages, conversationId: ctx.params.id } };
});

route('PATCH', '/api/conversations/:id', async (ctx) => {
  const user = requirePermission(ctx, 'conversation.write.own');
  const row = conversations.renameConversation(user.id, ctx.params.id, ctx.body.title);
  return { body: { conversation: row } };
});

route('DELETE', '/api/conversations/:id', async (ctx) => {
  const user = requirePermission(ctx, 'conversation.write.own');
  const result = conversations.deleteConversation(user.id, ctx.params.id);
  db.audit({ userId: user.id, action: 'conversation.delete', subject: ctx.params.id, ip: ctx.ip });
  return { body: result };
});

// ---- chat

route('GET', '/api/chat/messages', async (ctx) => {
  const user = requireUser(ctx);
  const conversation = conversations.ensureDefaultConversation(user.id);
  const messages = conversations.listMessages(user.id, conversation.id, { limit: 200 });
  return {
    body: {
      messages,
      conversation: { id: conversation.id, title: conversation.title },
      model: neon.describeModel(),
    },
  };
});

route('DELETE', '/api/chat/messages', async (ctx) => {
  const user = requireUser(ctx);
  const conversationId = ctx.query.conversationId || conversations.ensureDefaultConversation(user.id).id;
  const conversation = db.get('SELECT * FROM conversations WHERE id = ? AND user_id = ?', conversationId, user.id);
  if (!conversation) fail(404, 'NOT_FOUND', 'That conversation does not exist.');
  db.run('DELETE FROM messages WHERE conversation_id = ? AND user_id = ?', conversation.id, user.id);
  db.run('UPDATE conversations SET last_message_at = NULL, updated_at = ? WHERE id = ?', db.now(), conversation.id);
  db.audit({ userId: user.id, action: 'chat.clear', subject: conversation.id, ip: ctx.ip });
  return { body: { ok: true, conversationId: conversation.id } };
});

route('POST', '/api/chat', async (ctx) => {
  const user = requireUser(ctx);
  const limit = chatLimiter.take(`chat:${user.id}`);
  if (!limit.ok) fail(429, 'RATE_LIMITED', 'Slow down a moment — too many messages in a row.', { retryAfter: limit.retryAfter });

  const message = String(ctx.body.message || '').trim().slice(0, 8000);

  // Attachments: images go to the model as image parts; text files are inlined
  // as text. Anything else is refused rather than silently dropped.
  const rawFiles = Array.isArray(ctx.body.attachments) ? ctx.body.attachments : [];
  if (rawFiles.length > 4) fail(400, 'TOO_MANY_FILES', 'Attach at most 4 files to a single message.');

  const images = [];
  const fileNotes = [];
  const attachedNames = [];
  let attachedBytes = 0;

  for (const raw of rawFiles) {
    const name = String(raw?.name || 'file').replace(/[\r\n\t]/g, ' ').trim().slice(0, 120) || 'file';
    const mimeType = String(raw?.mimeType || 'application/octet-stream').toLowerCase();
    const data = typeof raw?.data === 'string' ? raw.data.replace(/\s+/g, '') : '';
    if (!data) fail(400, 'EMPTY_FILE', `"${name}" arrived empty. Try attaching it again.`);
    const bytes = Math.floor((data.length * 3) / 4);
    if (bytes > 5_000_000) fail(413, 'FILE_TOO_LARGE', `"${name}" is too large. Attach files under 5 MB.`);
    attachedBytes += bytes;
    if (attachedBytes > 10_000_000) fail(413, 'FILES_TOO_LARGE', 'Those attachments are too large together. Keep the total under 10 MB.');

    if (mimeType.startsWith('image/')) {
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif'].includes(mimeType)) {
        fail(400, 'UNSUPPORTED_IMAGE', `"${name}": use a PNG, JPEG, WebP or HEIC image.`);
      }
      images.push({ mimeType, data });
    } else if (mimeType.startsWith('text/') || /json|xml|csv|javascript|typescript|markdown|yaml|sql/.test(mimeType)) {
      const text = Buffer.from(data, 'base64').toString('utf8').slice(0, 100_000);
      fileNotes.push(`--- attached file: ${name} ---\n${text}`);
    } else {
      fail(400, 'UNSUPPORTED_FILE', `"${name}": this build can read images and text files only. Nothing was attached.`);
    }
    attachedNames.push(name);
  }

  if (!message && !attachedNames.length) fail(400, 'EMPTY_MESSAGE', 'Type a message first.');

  // A conversation is created on first use and reused after. History is read from
  // that conversation only, bounded by contextWindow, never mixed with another.
  const requestedConversation = ctx.body.conversationId
    ? db.get('SELECT * FROM conversations WHERE id = ? AND user_id = ?', String(ctx.body.conversationId), user.id)
    : null;
  if (ctx.body.conversationId && !requestedConversation) fail(404, 'NOT_FOUND', 'That conversation does not exist.');
  const conversation = requestedConversation || conversations.ensureDefaultConversation(user.id);
  const context = conversations.contextWindow(user.id, conversation.id);

  const preferenceMemory = db.all(
    "SELECT title, content, scope FROM memories WHERE user_id = ? AND status = 'active' AND scope IN ('preference','fact','project') ORDER BY pinned DESC, created_at DESC LIMIT 20",
    user.id
  );
  const relevant = message ? memory.retrieveRelevant(user.id, message, 6) : [];
  const memoryLines = [...new Map([...preferenceMemory, ...relevant].map((item) => [item.title + item.content, item])).values()];

  const system = [
    'You are E.V., the assistant at the centre of ULTRON OS — a personal AI operating system.',
    'You are direct, warm and specific. You never pretend to have done something you did not do.',
    'You cannot browse, run commands, or act on the user\'s accounts. If something needs a real action, say what the user must do.',
    'If you are unsure, say so plainly. Never invent facts, sources, figures or file names.',
    memoryLines.length
      ? `What you remember about this user:\n${memoryLines.map((m) => `- [${m.scope}] ${m.title}: ${m.content}`).join('\n')}`
      : 'You have no stored memories about this user yet.',
  ].join('\n');

  const transcript = context.messages
    .map((row) => `${row.role === 'assistant' ? 'E.V.' : 'User'}: ${row.content}`)
    .join('\n');

  const attachmentBlock = fileNotes.length ? `\n\nAttached text files:\n${fileNotes.join('\n\n')}` : '';
  const userTurn = message
    || (images.length ? 'Look at the attached image and tell me what you see.' : 'Read the attached file and tell me what matters in it.');

  let reply;
  let latencyMs = null;
  let usage = null;
  try {
    const result = await neon.complete({
      system,
      prompt: `${transcript ? `Conversation so far:\n${transcript}\n\n` : ''}User: ${userTurn}${attachmentBlock}`,
      images,
      userId: user.id,
      temperature: 0.7,
      maxOutputTokens: 1600,
      requestId: ctx.requestId,
    });
    reply = result.text;
    latencyMs = result.latencyMs;
    usage = result.usage;
  } catch (err) {
    aegis.recordSecurityEvent({
      category: 'neon', type: 'chat.failed', severity: 'low', outcome: 'detected',
      userId: user.id, detail: { code: err.code || null }, ip: ctx.ip, requestId: ctx.requestId,
    });
    fail(err.status || 502, err.code || 'MODEL_UNREACHABLE', err.message);
  }

  const storedMessage = attachedNames.length
    ? `${message || '(no message)'}\n\n[attached: ${attachedNames.join(', ')}]`
    : message;
  db.tx(() => {
    conversations.appendMessage({ userId: user.id, conversationId: conversation.id, role: 'user', content: storedMessage });
    conversations.appendMessage({ userId: user.id, conversationId: conversation.id, role: 'assistant', content: reply });
  });

  return {
    body: {
      reply,
      model: neon.modelName(),
      provider: 'Google Gemini',
      simulated: true,
      attachments: attachedNames,
      conversationId: conversation.id,
      latencyMs,
      usage,
      memoryUsed: memoryLines.length,
    },
  };
});

// ---- tasks

route('GET', '/api/tasks', async (ctx) => {
  const user = requireUser(ctx);
  return {
    body: {
      tasks: argon.listTasks(user.id, Number(ctx.query.limit) || 50),
      approvals: argon.listApprovals('pending', ctx.user ? ctx.user.id : null),
    },
  };
});

route('POST', '/api/tasks', async (ctx) => {
  const user = requireUser(ctx);
  const prompt = String(ctx.body.prompt || '').trim();
  if (!prompt) fail(400, 'EMPTY_TASK', 'Describe what you want done.');
  const agentSlug = ctx.body.agent ? String(ctx.body.agent).trim() : null;
  if (agentSlug && !registry.getAgent(agentSlug)) fail(400, 'UNKNOWN_AGENT', 'That agent is not in the registry.');
  if (agentSlug) {
    const workspace = agentspec.agentWorkspace(user.id, agentSlug);
    if (workspace && !workspace.available) {
      fail(409, 'AGENT_BLOCKED', workspace.statusDetail, { agent: agentSlug, status: workspace.status });
    }
  }

  const task = await argon.createTask({ userId: user.id, prompt, agentSlug });
  db.audit({ userId: user.id, action: 'task.create', subject: task.id, meta: { prompt: prompt.slice(0, 200) }, ip: ctx.ip });
  return { status: 201, body: { task } };
});

route('GET', '/api/tasks/:taskId', async (ctx) => {
  const user = requireUser(ctx);
  const task = argon.taskView(ctx.params.taskId);
  if (!task) fail(404, 'NOT_FOUND', 'That task does not exist.');
  const owner = db.get('SELECT user_id FROM tasks WHERE id = ?', task.id);
  if (!owner || owner.user_id !== user.id) fail(404, 'NOT_FOUND', 'That task does not exist.');
  return { body: { task } };
});

route('POST', '/api/tasks/:taskId/cancel', async (ctx) => {
  const user = requireUser(ctx);
  const task = argon.cancelTask(ctx.params.taskId, user.id);
  db.audit({ userId: user.id, action: 'task.cancel', subject: task.id, ip: ctx.ip });
  return { body: { task } };
});

// ---- approvals

route('GET', '/api/approvals', async (ctx) => {
  const user = requireUser(ctx);
  return { body: { approvals: argon.listApprovals(String(ctx.query.status || 'pending'), user.id) } };
});

route('POST', '/api/approvals/:id/decide', async (ctx) => {
  const user = requireUser(ctx);
  const decision = String(ctx.body.decision || '');
  if (!['approve', 'deny'].includes(decision)) {
    fail(400, 'BAD_DECISION', 'Decision must be approve or deny.');
  }
  const approval = argon.decideApproval({ approvalId: ctx.params.id, decision, userId: user.id });
  db.audit({ userId: user.id, action: `approval.${decision}`, subject: approval.id, ip: ctx.ip });
  return { body: { approval } };
});

// ---- NEON

route('GET', '/api/neon', async (ctx) => {
  requireUser(ctx);
  return {
    body: {
      model: neon.describeModel(),
      lastSuccessfulCall: neon.lastSuccessfulCall(),
      recentCalls: neon.recentCalls(20),
    },
  };
});

route('POST', '/api/neon/health/check', async (ctx) => {
  requirePermission(ctx, 'system.health.read');
  const limit = passkeyLimiter.take(`neonhealth:${ctx.user.id}`);
  if (!limit.ok) fail(429, 'RATE_LIMITED', 'That check was run recently. Try again shortly.');
  const provider = await neon.providerHealth({ force: true });
  return { body: { provider, model: neon.describeModel() } };
});

// ---- health (public, sanitised)

route('GET', '/api/health', async () => {
  const ready = health.readiness();
  const snapshot = health.snapshot();
  return {
    body: {
      status: ready.status,
      liveness: health.liveness(),
      readiness: ready,
      services: snapshot.services.map((service) => ({
        service: service.service,
        state: service.state,
        verified: service.verified === true,
      })),
      note: snapshot.note,
    },
  };
});

route('GET', '/api/health/ready', async () => {
  const ready = health.readiness();
  return { status: ready.status === 'ready' ? 200 : 503, body: ready };
});

route('GET', '/api/health/detail', async (ctx) => {
  requireUser(ctx);
  return { body: health.snapshot() };
});

route('GET', '/api/system/status', async (ctx) => {
  const user = requireUser(ctx);
  return { body: health.systemStatus(user.id) };
});

// ---- News (real feed or an explicit empty state)

route('GET', '/api/news', async (ctx) => {
  requireUser(ctx);
  const snapshot = await news.newsSnapshot({ force: ctx.query.refresh === '1' });
  return { body: snapshot };
});

route('GET', '/api/news/video', async (ctx) => {
  requireUser(ctx);
  const snapshot = await news.videoSnapshot({ force: ctx.query.refresh === '1' });
  return { body: snapshot };
});

route('GET', '/api/news/headlines', async (ctx) => {
  requireUser(ctx);
  const snapshot = await news.headlinesSnapshot({ force: ctx.query.refresh === '1' });
  return { body: snapshot };
});

// ---- Trading (market information only; no order route exists)

route('GET', '/api/trading', async (ctx) => {
  const user = requireUser(ctx);
  const watchlist = workspaces.listWatchlist(user.id);
  const snapshot = await market.marketSnapshot(watchlist, { force: ctx.query.refresh === '1' });
  return {
    body: {
      ...snapshot,
      watchlist,
      bot: await market.readRemoteBotStatus(),
      environment: market.environment({ connected: snapshot.connected === true }),
      tradingImplemented: false,
      orderRoute: null,
    },
  };
});

route('GET', '/api/trading/bot', async (ctx) => {
  const user = requireUser(ctx);
  return {
    body: {
      bot: await market.readRemoteBotStatus(),
      environment: market.environment(),
      note: 'A bot configuration screen is not a running bot. Nothing here can place an order.',
    },
  };
});

// Opening a trading workspace records an acknowledgement. It never places an
// order, and there is no code path in this server that could.
route('POST', '/api/trading/session', async (ctx) => {
  const user = requireUser(ctx);
  if (ctx.body.acknowledge !== true) {
    fail(
      400,
      'ACKNOWLEDGEMENT_REQUIRED',
      'Confirm that you understand this workspace cannot place orders and that live trading is unavailable in this build.',
      { requires: 'acknowledge: true' }
    );
  }
  const env = market.environment();
  const mode = ctx.body.mode === 'live' && env.live.available ? 'live' : 'view_only';
  const session = workspaces.recordTradingSession(user.id, {
    mode,
    acknowledged: true,
    note: String(ctx.body.note || '').slice(0, 300),
  });
  db.audit({ userId: user.id, action: 'trading.session_opened', subject: session.id, meta: { mode }, ip: ctx.ip });
  return {
    status: 201,
    body: {
      session: { ...session, acknowledged: true },
      environment: env,
      note: 'Acknowledge recorded. No order was placed, no broker was contacted and no money moved.',
    },
  };
});

route('POST', '/api/trading/watchlist', async (ctx) => {
  const user = requireUser(ctx);
  const item = workspaces.addWatchlist(user.id, ctx.body);
  db.audit({ userId: user.id, action: 'trading.watchlist_add', subject: item.symbol, ip: ctx.ip });
  return { status: 201, body: { item, watchlist: workspaces.listWatchlist(user.id) } };
});

route('DELETE', '/api/trading/watchlist/:id', async (ctx) => {
  const user = requireUser(ctx);
  const removed = workspaces.removeWatchlist(user.id, ctx.params.id);
  if (!removed) fail(404, 'NOT_FOUND', 'That watchlist entry does not exist.');
  return { body: { ok: true, watchlist: workspaces.listWatchlist(user.id) } };
});

// ---- Wellbeing

route('GET', '/api/wellbeing', async (ctx) => {
  const user = requireUser(ctx);
  return {
    body: {
      entries: workspaces.listWellbeing(user.id, { kind: ctx.query.kind || null }),
      summary: workspaces.wellbeingSummary(user.id),
      note: 'Private to your account. Nothing here is medical advice or an imported health metric.',
    },
  };
});

route('POST', '/api/wellbeing', async (ctx) => {
  const user = requireUser(ctx);
  const entry = workspaces.createWellbeing(user.id, ctx.body);
  db.audit({ userId: user.id, action: 'wellbeing.create', subject: entry.kind, ip: ctx.ip });
  return { status: 201, body: { entry } };
});

route('DELETE', '/api/wellbeing/:id', async (ctx) => {
  const user = requireUser(ctx);
  if (!workspaces.deleteWellbeing(user.id, ctx.params.id)) fail(404, 'NOT_FOUND', 'That entry does not exist.');
  return { body: { ok: true } };
});

// ---- Finance

route('GET', '/api/finance', async (ctx) => {
  const user = requireUser(ctx);
  return {
    body: {
      entries: workspaces.listFinance(user.id),
      summary: workspaces.financeSummary(user.id),
      cards: cards.listCards(user.id),
      cardProvider: cards.providerStatus(),
      cardSummary: cards.summary(user.id),
      savings: workspaces.listSavings(user.id),
      savingsSummary: workspaces.savingsSummary(user.id),
      note: 'Manual entries are typed by you. A card appears only after a configured provider confirmed masked facts; no card number is ever collected here.',
    },
  };
});

route('POST', '/api/finance/cards/link', async (ctx) => {
  const user = requirePermission(ctx, 'vault.write.own');
  const session = await cards.startLink({ userId: user.id });
  db.audit({ userId: user.id, action: 'card.link_started', subject: session.provider, ip: ctx.ip });
  return { body: session };
});

route('POST', '/api/finance/cards/complete', async (ctx) => {
  const user = requirePermission(ctx, 'vault.write.own');
  const card = await cards.completeLink({ userId: user.id, sessionId: ctx.body.sessionId });
  db.audit({ userId: user.id, action: 'card.linked', subject: card.brand, meta: { provider: card.provider }, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'finance', type: 'card.linked', severity: 'high', outcome: 'allowed',
    userId: user.id, subject: card.brand, ip: ctx.ip, requestId: ctx.requestId,
  });
  return { status: 201, body: { card, note: 'Only masked, provider-approved facts were stored. ULTRON holds no card number.' } };
});

route('DELETE', '/api/finance/cards/:id', async (ctx) => {
  const user = requireUser(ctx);
  if (!cards.deleteCard(user.id, ctx.params.id)) fail(404, 'NOT_FOUND', 'That card is not linked to this account.');
  db.audit({ userId: user.id, action: 'card.removed', subject: ctx.params.id, ip: ctx.ip });
  return { body: { ok: true } };
});

route('POST', '/api/finance/savings', async (ctx) => {
  const user = requireUser(ctx);
  const goal = workspaces.createSavings(user.id, ctx.body);
  db.audit({ userId: user.id, action: 'savings.create', subject: goal.id, ip: ctx.ip });
  return { status: 201, body: { goal: workspaces.listSavings(user.id).find((row) => row.id === goal.id) } };
});

route('PATCH', '/api/finance/savings/:id', async (ctx) => {
  const user = requireUser(ctx);
  const goal = workspaces.updateSavings(user.id, ctx.params.id, ctx.body);
  db.audit({ userId: user.id, action: 'savings.update', subject: goal.id, ip: ctx.ip });
  return { body: { goal: workspaces.listSavings(user.id).find((row) => row.id === goal.id) } };
});

route('DELETE', '/api/finance/savings/:id', async (ctx) => {
  const user = requireUser(ctx);
  if (!workspaces.deleteSavings(user.id, ctx.params.id)) fail(404, 'NOT_FOUND', 'That savings goal does not exist.');
  return { body: { ok: true } };
});

route('POST', '/api/finance', async (ctx) => {
  const user = requireUser(ctx);
  const entry = workspaces.createFinance(user.id, ctx.body);
  db.audit({ userId: user.id, action: 'finance.create', subject: entry.kind, meta: { currency: entry.currency }, ip: ctx.ip });
  return { status: 201, body: { entry } };
});

route('DELETE', '/api/finance/:id', async (ctx) => {
  const user = requireUser(ctx);
  if (!workspaces.deleteFinance(user.id, ctx.params.id)) fail(404, 'NOT_FOUND', 'That entry does not exist.');
  return { body: { ok: true } };
});

// ---- Shopping

route('GET', '/api/shopping', async (ctx) => {
  const user = requireUser(ctx);
  return {
    body: {
      items: workspaces.listShopping(user.id, { status: ctx.query.status || null }),
      summary: workspaces.shoppingSummary(user.id),
      note: 'A research list. No order is placed and no live price or stock level is claimed.',
    },
  };
});

route('POST', '/api/shopping', async (ctx) => {
  const user = requireUser(ctx);
  const item = workspaces.createShopping(user.id, ctx.body);
  return { status: 201, body: { item } };
});

route('PATCH', '/api/shopping/:id', async (ctx) => {
  const user = requireUser(ctx);
  return { body: { item: workspaces.updateShopping(user.id, ctx.params.id, ctx.body) } };
});

route('DELETE', '/api/shopping/:id', async (ctx) => {
  const user = requireUser(ctx);
  if (!workspaces.deleteShopping(user.id, ctx.params.id)) fail(404, 'NOT_FOUND', 'That entry does not exist.');
  return { body: { ok: true } };
});

// ---- Prayer times and Qibla direction (respectful, no rulings)

route('GET', '/api/prayer', async (ctx) => {
  const user = requireUser(ctx);
  const lat = prayer.validCoord(ctx.query.lat, -90, 90);
  const lon = prayer.validCoord(ctx.query.lon, -180, 180);
  if (lat === null || lon === null) fail(400, 'INVALID_COORDINATES', 'Provide latitude (-90..90) and longitude (-180..180).');
  try {
    const result = await prayer.prayerTimes(lat, lon);
    db.audit({ userId: user.id, action: 'prayer.times', subject: `${lat},${lon}`, ip: ctx.ip });
    return { body: result };
  } catch (error) {
    log.warn('prayer.failed', { error: error.message });
    return { body: { state: 'unavailable', message: 'Prayer times could not be read from the upstream service. No times are shown.', error: error.message } };
  }
});

// ---- Devices (ORBIT registry, honestly not connected)

route('GET', '/api/devices', async (ctx) => {
  const user = requireUser(ctx);
  return {
    body: {
      devices: workspaces.listDevices(user.id),
      orbit: workspaces.deviceStatus(user.id),
    },
  };
});

route('POST', '/api/devices', async (ctx) => {
  const user = requireUser(ctx);
  const device = workspaces.registerDevice(user.id, ctx.body);
  db.audit({ userId: user.id, action: 'device.register', subject: device.name, ip: ctx.ip });
  return { status: 201, body: { device: { ...device, verified: false } } };
});

route('DELETE', '/api/devices/:id', async (ctx) => {
  const user = requireUser(ctx);
  if (!workspaces.deleteDevice(user.id, ctx.params.id)) fail(404, 'NOT_FOUND', 'That device does not exist.');
  return { body: { ok: true } };
});

// ---- AEGIS security

route('GET', '/api/security', async (ctx) => {
  const user = requireUser(ctx);
  const scopeAll = canSeeAll(user);
  return {
    body: {
      ...aegis.aegisStatus({ userId: scopeAll ? null : user.id }),
      scope: scopeAll ? 'all accounts' : 'this account',
      events: aegis.recentSecurityEvents({ limit: 20, userId: scopeAll ? null : user.id }),
    },
  };
});

route('GET', '/api/security/events', async (ctx) => {
  const user = requireUser(ctx);
  const scopeAll = canSeeAll(user);
  const { limit } = paginate(ctx.query, { defaultLimit: 50, maxLimit: 300 });
  return {
    body: {
      events: aegis.recentSecurityEvents({
        limit,
        severity: ctx.query.severity || null,
        type: ctx.query.type || null,
        userId: scopeAll ? (ctx.query.userId || null) : user.id,
      }),
      scope: scopeAll ? 'all' : 'own',
    },
  };
});

route('POST', '/api/security/incidents/:id/resolve', async (ctx) => {
  const user = requireUser(ctx);
  if (!aegis.can(user, 'security.read.all')) fail(403, 'FORBIDDEN', 'Only the owner can resolve incidents.');
  const event = aegis.resolveIncident({
    eventId: ctx.params.id, resolvedBy: user.id, note: String(ctx.body.note || '').slice(0, 500),
  });
  db.audit({ userId: user.id, action: 'security.incident_resolved', subject: event.id, ip: ctx.ip });
  return { body: { event } };
});

// ---- VAULT

route('GET', '/api/vault', async (ctx) => {
  const user = requirePermission(ctx, 'vault.read.own');
  const status = vault.status();
  return {
    body: {
      secrets: vault.listSecrets(user.id),
      system: aegis.can(user, 'vault.read.system') ? vault.listSystemSecretNames() : [],
      status: { ...status, keyFingerprint: aegis.can(user, 'vault.read.system') ? status.keyFingerprint : undefined },
      note: 'Values are never returned by this endpoint. Reads happen inside the server only.',
    },
  };
});

route('POST', '/api/vault', async (ctx) => {
  const user = requirePermission(ctx, 'vault.write.own');
  const limit = vaultLimiter.take(`vault:${user.id}`);
  if (!limit.ok) fail(429, 'RATE_LIMITED', 'Too many vault operations. Try again shortly.');

  const scope = String(ctx.body.scope || 'user');
  if (scope === 'system' && !aegis.can(user, 'vault.write.system')) {
    fail(403, 'FORBIDDEN', 'Only the owner can store a system secret.');
  }
  if (scope !== 'user' && scope !== 'system') fail(400, 'BAD_SCOPE', 'Scope must be user or system.');

  const result = vault.setSecret({
    userId: scope === 'system' ? null : user.id,
    scope,
    name: ctx.body.name,
    value: ctx.body.value,
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  db.audit({ userId: user.id, action: 'vault.write', subject: result.name, meta: { scope }, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'vault', type: 'vault.write', severity: 'high', outcome: 'allowed',
    userId: user.id, subject: result.name, detail: { scope }, ip: ctx.ip, requestId: ctx.requestId,
  });
  return { status: 201, body: { secret: result, note: 'Stored encrypted. The value is never returned.' } };
});

route('POST', '/api/vault/:name/rotate', async (ctx) => {
  const user = requirePermission(ctx, 'vault.write.own');
  const scope = String(ctx.body.scope || 'user');
  if (scope === 'system' && !aegis.can(user, 'vault.write.system')) fail(403, 'FORBIDDEN', 'Not allowed.');
  const result = vault.rotateSecret({
    userId: scope === 'system' ? null : user.id,
    scope,
    name: ctx.params.name,
    value: ctx.body.value,
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  db.audit({ userId: user.id, action: 'vault.rotate', subject: result.name, meta: { scope }, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'vault', type: 'vault.rotate', severity: 'high', outcome: 'allowed',
    userId: user.id, subject: result.name, ip: ctx.ip, requestId: ctx.requestId,
  });
  return { body: { secret: result } };
});

route('DELETE', '/api/vault/:name', async (ctx) => {
  const user = requirePermission(ctx, 'vault.write.own');
  const scope = String(ctx.query.scope || 'user');
  if (scope === 'system' && !aegis.can(user, 'vault.write.system')) fail(403, 'FORBIDDEN', 'Not allowed.');
  const deleted = vault.deleteSecret({
    userId: scope === 'system' ? null : user.id,
    scope,
    name: ctx.params.name,
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
  if (!deleted) fail(404, 'NOT_FOUND', 'That secret does not exist.');
  db.audit({ userId: user.id, action: 'vault.delete', subject: ctx.params.name, meta: { scope }, ip: ctx.ip });
  aegis.recordSecurityEvent({
    category: 'vault', type: 'vault.delete', severity: 'high', outcome: 'allowed',
    userId: user.id, subject: ctx.params.name, ip: ctx.ip, requestId: ctx.requestId,
  });
  return { body: { ok: true } };
});

route('GET', '/api/vault/access', async (ctx) => {
  const user = requireUser(ctx);
  if (!aegis.can(user, 'vault.read.system')) fail(403, 'FORBIDDEN', 'Only the owner can review vault access.');
  return { body: { entries: vault.recentAccess(100) } };
});

// ---- SENTINEL

function sentinelContext(ctx) {
  return {
    origin: requestOrigin(ctx.req),
    rpId: sentinel.relyingPartyId(requestHost(ctx.req)),
  };
}

route('GET', '/api/sentinel', async (ctx) => {
  const user = requireUser(ctx);
  return {
    body: {
      capability: sentinel.capability({ rpId: sentinelContext(ctx).rpId }),
      credentials: sentinel.listCredentials(user.id),
      origin: sentinelContext(ctx).origin,
    },
  };
});

route('POST', '/api/sentinel/register/options', async (ctx) => {
  const user = requirePermission(ctx, 'sentinel.manage.own');
  const limit = passkeyLimiter.take(`passkey-register:${user.id}`);
  if (!limit.ok) fail(429, 'RATE_LIMITED', 'Too many passkey attempts. Try again shortly.');
  const { rpId } = sentinelContext(ctx);
  return { body: sentinel.registrationOptions({ user, rpId }) };
});

route('POST', '/api/sentinel/register/verify', async (ctx) => {
  const user = requirePermission(ctx, 'sentinel.manage.own');
  const limit = passkeyLimiter.take(`passkey-register-verify:${user.id}`);
  if (!limit.ok) fail(429, 'RATE_LIMITED', 'Too many passkey attempts. Try again shortly.');
  const { origin, rpId } = sentinelContext(ctx);
  try {
    const credential = sentinel.verifyRegistration({
      user,
      credential: ctx.body.credential,
      origin,
      rpId,
      label: String(ctx.body.label || 'Passkey').slice(0, 80),
    });
    db.audit({ userId: user.id, action: 'sentinel.credential_registered', subject: credential.id, ip: ctx.ip });
    return { status: 201, body: { credential } };
  } catch (error) {
    aegis.recordSecurityEvent({
      category: 'sentinel', type: 'credential.registration_failed', severity: 'medium', outcome: 'blocked',
      userId: user.id, detail: { message: error.message }, ip: ctx.ip, requestId: ctx.requestId,
    });
    fail(400, 'PASSKEY_FAILED', error.message);
  }
});

route('POST', '/api/sentinel/login/options', async (ctx) => {
  const limit = passkeyLimiter.take(`passkey-login:${ctx.ip}`);
  if (!limit.ok) fail(429, 'RATE_LIMITED', 'Too many attempts. Try again shortly.');
  const email = String(ctx.body.email || '').trim().toLowerCase();
  const user = email ? db.get('SELECT id, email, role FROM users WHERE email = ? AND disabled_at IS NULL', email) : null;
  const { rpId } = sentinelContext(ctx);
  return { body: sentinel.authenticationOptions({ user, rpId }) };
});

route('POST', '/api/sentinel/login/verify', async (ctx) => {
  const limit = passkeyLimiter.take(`passkey-login-verify:${ctx.ip}`);
  if (!limit.ok) fail(429, 'RATE_LIMITED', 'Too many attempts. Try again shortly.');
  const { origin, rpId } = sentinelContext(ctx);
  try {
    const { user } = sentinel.verifyAssertion({
      credential: ctx.body.credential,
      origin, rpId, ip: ctx.ip, requestId: ctx.requestId,
    });
    const { sessionId, expires } = createSession(user.id, ctx.req.headers['user-agent'], { ip: ctx.ip, label: 'Passkey' });
    db.run('UPDATE users SET last_login_at = ? WHERE id = ?', db.now(), user.id);
    db.audit({ userId: user.id, action: 'auth.login_passkey', ip: ctx.ip });
    return {
      body: { user: { id: user.id, email: user.email, role: user.role }, sessionId },
      headers: { 'set-cookie': sessionCookie(sessionId, expires, secureCookie(ctx.req)) },
    };
  } catch (error) {
    aegis.recordSecurityEvent({
      category: 'sentinel', type: 'auth.passkey_failed', severity: 'medium', outcome: 'blocked',
      detail: { message: error.message }, ip: ctx.ip, requestId: ctx.requestId,
    });
    fail(401, 'PASSKEY_FAILED', error.message);
  }
});

route('DELETE', '/api/sentinel/credentials/:id', async (ctx) => {
  const user = requirePermission(ctx, 'sentinel.manage.own');
  const result = sentinel.revokeCredential({
    userId: user.id, credentialId: ctx.params.id, ip: ctx.ip, requestId: ctx.requestId,
  });
  db.audit({ userId: user.id, action: 'sentinel.credential_revoked', subject: result.id, ip: ctx.ip });
  return { body: result };
});

// ---- jobs (owner)

route('GET', '/api/jobs', async (ctx) => {
  const user = requireUser(ctx);
  if (!aegis.can(user, 'security.read.all')) fail(403, 'FORBIDDEN', 'Only the owner can inspect background jobs.');
  return { body: { status: jobs.status(), jobs: jobs.listJobs(50) } };
});

route('POST', '/api/jobs/tick', async (ctx) => {
  const user = requireUser(ctx);
  if (!aegis.can(user, 'security.read.all')) fail(403, 'FORBIDDEN', 'Only the owner can run jobs.');
  const result = await jobs.tick();
  return { body: { result, status: jobs.status() } };
});

// Runs one named maintenance job immediately. Only job types that already have a
// registered handler can be requested, so this cannot be used to inject work.
route('POST', '/api/jobs/run', async (ctx) => {
  const user = requireUser(ctx);
  if (!aegis.can(user, 'security.read.all')) fail(403, 'FORBIDDEN', 'Only the owner can run jobs.');
  const type = String(ctx.body.type || '').trim();
  const registered = jobs.status().registeredHandlers;
  if (!registered.includes(type)) {
    fail(400, 'UNKNOWN_JOB', `No maintenance job named "${type}" exists. Known jobs: ${registered.join(', ')}.`);
  }
  jobs.enqueue({ type });
  let result = null;
  for (let index = 0; index < 10; index += 1) {
    const ran = await jobs.tick();
    if (!ran) break;
    if (ran.type === type) { result = ran; break; }
  }
  return { body: { result, status: jobs.status() } };
});

// ---- status + audit

route('GET', '/api/status', async (ctx) => {
  const agents = db.all('SELECT status, COUNT(*) AS n FROM agents GROUP BY status');
  const integrations = db.get(
    "SELECT SUM(CASE WHEN status = 'live' THEN 1 ELSE 0 END) AS live, COUNT(*) AS total FROM integrations"
  );
  const recentCalls = neon.recentCalls(10);
  const healthSnapshot = health.snapshot();
  return {
    body: {
      system: {
        name: 'ULTRON OS',
        version: '1.0.0',
        startedAt: new Date(STARTED_AT).toISOString(),
        uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
        node: process.version,
        database: process.env.ULTRON_DB || './ultron.db',
        migrations: db.schemaState(),
      },
      model: neon.describeModel(),
      market: market.providerStatus(),
      news: news.providerStatus(),
      pages: pages.pageSummary(),
      agents: agents.reduce((acc, row) => ({ ...acc, [row.status]: row.n }), {}),
      agentsCatalogue: agentspec.catalogueSummary(ctx.user ? ctx.user.id : null),
      argon: argon.engineState(),
      executionStates: argon.executionStats(ctx.user ? ctx.user.id : null),
      integrations: {
        total: Number(integrations?.total) || 0,
        live: Number(integrations?.live) || 0,
      },
      tasks: {
        total: db.count('SELECT COUNT(*) AS n FROM tasks WHERE user_id = ?', ctx.user ? ctx.user.id : ''),
        running: argon.engineState().running.length,
        awaitingYou: argon.listApprovals('pending').length,
      },
      memory: {
        items: ctx.user ? db.count('SELECT COUNT(*) AS n FROM memories WHERE user_id = ?', ctx.user.id) : 0,
        replicated: false,
      },
      services: healthSnapshot.services,
      readiness: healthSnapshot.ready,
      recentModelCalls: recentCalls,
      honesty: [
        'Agents are registered by default. They are not background processes.',
        'A step that needs a real external action stops and asks you first.',
        'No API key is ever sent to the browser.',
        'A service marked initialised is not proof that every feature behind it works; the verifier covers what is claimed.',
      ],
    },
  };
});

route('GET', '/api/pages', async () => ({
  body: {
    pages: pages.listPages(),
    screens: pages.listScreens(),
    summary: pages.pageSummary(),
    note: 'Page identities are only named where the approved structure states them. An unassigned slot is not an implementation.',
  },
}));

route('GET', '/api/audit', async (ctx) => {
  const user = requireUser(ctx);
  const { limit, offset } = paginate(ctx.query, { defaultLimit: 100, maxLimit: 500 });
  // The audit log is not every user's diary: the owner sees the whole trail,
  // everyone else sees only the entries they caused or that name them.
  const rows = user.role === 'owner'
    ? db.all('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ? OFFSET ?', limit, offset)
    : db.all(
      'SELECT * FROM audit_log WHERE user_id = ? OR subject = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
      user.id, user.email, limit, offset
    );
  const total = user.role === 'owner'
    ? db.count('SELECT COUNT(*) AS n FROM audit_log')
    : db.count('SELECT COUNT(*) AS n FROM audit_log WHERE user_id = ? OR subject = ?', user.id, user.email);
  return {
    body: {
      entries: rows,
      scope: user.role === 'owner' ? 'all' : 'own',
      total,
      pagination: { limit, offset, page: Math.floor(offset / limit) + 1 },
    },
  };
});

// ---------------------------------------------------------------- static files

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  let relative;
  try {
    relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.replace(/^\/+/, ''));
  } catch {
    return false; // malformed percent-encoding is not a file
  }
  const target = path.resolve(PUBLIC_DIR, relative);
  if (!target.startsWith(PUBLIC_DIR + path.sep) && target !== path.join(PUBLIC_DIR, 'index.html')) {
    return false;
  }
  let stat;
  try {
    stat = statSync(target);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(target).toLowerCase();
  const isHtml = ext === '.html';
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': isHtml ? 'no-store' : 'public, max-age=300',
    'x-content-type-options': 'nosniff',
  });
  if (req.method === 'HEAD') return res.end(), true;
  createReadStream(target).pipe(res);
  return true;
}

// ---------------------------------------------------------------- SSE

function streamTaskEvents(ctx, taskId) {
  const user = requireUser(ctx);
  const owner = db.get('SELECT user_id FROM tasks WHERE id = ?', taskId);
  if (!owner || owner.user_id !== user.id) fail(404, 'NOT_FOUND', 'That task does not exist.');

  const { res, req } = ctx;
  const after = Number(ctx.query.after || req.headers['last-event-id'] || 0) || 0;

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'x-request-id': ctx.requestId,
  });
  res.write('retry: 3000\n\n');

  const writeEvent = (event) => {
    res.write(`id: ${event.seq}\n`);
    res.write(`event: ${event.seq}\n`);
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  for (const event of argon.eventsSince(taskId, after)) writeEvent(event);

  const channel = `task:${taskId}`;
  const listener = (event) => writeEvent(event);
  argon.bus.on(channel, listener);

  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15000);
  heartbeat.unref?.();

  const close = () => {
    clearInterval(heartbeat);
    argon.bus.off(channel, listener);
    try { res.end(); } catch { /* already closed */ }
  };
  req.on('close', close);
  req.on('aborted', close);
  return { handled: true };
}

// ---------------------------------------------------------------- request handling

function sameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true; // curl and same-origin form posts
  // Browsers stamp Sec-Fetch-Site themselves and page scripts cannot set it, so
  // same-origin/none is authoritative even when a TLS-terminating proxy rewrites
  // the Host header (cloud previews, tunnels, reverse proxies). A request from a
  // foreign site carries crossorigin/same-site/none-of-the-above, not same-origin.
  const fetchSite = String(request.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite === 'same-origin' || fetchSite === 'none') return true;

  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const candidates = new Set();
  const host = String(request.headers.host || '').trim();
  if (host) candidates.add(host);
  const forwarded = String(request.headers['x-forwarded-host'] || '');
  for (const part of forwarded.split(',')) {
    const value = part.trim();
    if (value) candidates.add(value);
  }
  for (const part of String(process.env.ULTRON_PUBLIC_HOSTS || '').split(',')) {
    const value = part.trim();
    if (value) candidates.add(value);
  }
  return candidates.has(originHost);
}

function matchRoute(method, pathname) {
  for (const entry of routes) {
    if (entry.method !== method) continue;
    const match = entry.regex.exec(pathname);
    if (!match) continue;
    const params = {};
    entry.keys.forEach((key, index) => { params[key] = decodeURIComponent(match[index + 1]); });
    return { entry, params };
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const requestId = String(req.headers['x-request-id'] || '').slice(0, 120) || newRequestId();
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  // /api/v1/<route> is the same route as /api/<route>. Versioning is additive, so
  // the existing client keeps working unchanged.
  const routePath = pathname.startsWith('/api/v1/') ? pathname.replace('/api/v1', '/api') : pathname;

  res.setHeader('x-request-id', requestId);
  res.setHeader('x-frame-options', 'SAMEORIGIN');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-content-type-options', 'nosniff');
  // No inline scripts anywhere: the shell loads one module from the same
  // origin. Inline style attributes are used by the existing screens, so
  // styles allow them; nothing else may load from another origin.
  res.setHeader(
    'content-security-policy',
    // Scripts stay same-origin only. Media, embeds and poster images are allowed
    // over HTTPS because news video playback uses the publisher's own URL, which
    // is supplied by a configured feed - never by a page script.
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; "
    + "connect-src 'self'; media-src 'self' https: blob:; frame-src https:; font-src 'self'; "
    + "object-src 'none'; base-uri 'none'; form-action 'self'"
  );
  // The microphone is used only by the Speech page, after an explicit click. The
  // browser asks the user for permission itself; nothing is captured before that.
  res.setHeader('permissions-policy', 'camera=(), microphone=(self), geolocation=(), payment=()');

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': 'same-origin',
      'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'access-control-allow-headers': 'content-type, x-request-id',
    });
    return res.end();
  }

  // API
  if (routePath.startsWith('/api/')) {
    const ctx = {
      req, res, ip: clientIp(req), requestId,
      query: Object.fromEntries(url.searchParams.entries()),
      params: {}, body: {}, user: null,
    };
    ctx.user = sessionFor(req);

    try {
      if (['POST', 'DELETE', 'PUT', 'PATCH'].includes(req.method) && !sameOrigin(req)) {
        fail(403, 'BAD_ORIGIN', 'Cross-origin requests are not allowed.');
      }

      if (['POST', 'PATCH', 'PUT'].includes(req.method)) {
        ctx.body = await readBody(req, routePath === '/api/chat' ? MAX_CHAT_BODY : MAX_BODY);
      }

      // SSE is handled outside the normal JSON response path.
      const sse = /^\/api\/tasks\/([^/]+)\/events$/.exec(routePath);
      if (sse && req.method === 'GET') {
        ctx.params = { taskId: decodeURIComponent(sse[1]) };
        const result = streamTaskEvents(ctx, ctx.params.taskId);
        return result?.handled ? undefined : res.end();
      }

      const matched = matchRoute(req.method, routePath);
      if (!matched) fail(404, 'NO_ROUTE', `No route for ${req.method} ${pathname}.`);
      ctx.params = matched.params;

      const result = (await matched.entry.handler(ctx)) || {};
      if (result.handled) return undefined;
      return sendJson(res, result.status || 200, result.body ?? {}, result.headers || {}, requestId);
    } catch (err) {
      if (res.headersSent) {
        try { res.end(); } catch { /* nothing to do */ }
        return undefined;
      }
      const status = err instanceof HttpError ? err.status : (err?.status || 500);
      const code = err instanceof HttpError ? err.code : (err?.code || 'INTERNAL');
      const message = err instanceof HttpError ? err.message : redact(err?.message || 'Unexpected server error.');
      const extra = err instanceof HttpError ? (err.extra || {}) : {};

      if (status >= 500) {
        log.error('http.request.failed', { requestId, method: req.method, path: pathname, status, code, error: err?.stack || String(err) });
      } else {
        log.warn('http.request.rejected', { requestId, method: req.method, path: pathname, status, code });
      }

      return sendJson(res, status, {
        error: { code, message, requestId, ...extra },
      }, {}, requestId);
    } finally {
      log.info('http.request', {
        requestId,
        method: req.method,
        path: pathname,
        status: res.statusCode,
        ms: Date.now() - started,
        ip: ctx.ip,
        userId: ctx.user?.id || null,
      });
    }
  }

  // Pages
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (serveStatic(req, res, pathname)) return undefined;
    // Single-page app: unknown paths fall back to the shell.
    if (serveStatic(req, res, '/')) return undefined;
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }

  res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
  return res.end('Method not allowed');
});

// ---------------------------------------------------------------- boot

registry.seedRegistry();
const interrupted = argon.repairOrphans();
db.pruneSessions();

// Background maintenance. The queue is durable, so a restart resumes it.
jobs.registerHandler('memory.retention', async () => ({ archived: memory.archiveExpired() }));
jobs.registerHandler('sessions.prune', async () => {
  db.pruneSessions();
  return { pruned: true };
});
jobs.enqueue({ type: 'sessions.prune' });
jobs.enqueue({ type: 'memory.retention' });
jobs.start({ intervalMs: 60_000 });

setInterval(() => {
  db.pruneSessions();
  authLimiter.sweep();
  chatLimiter.sweep();
  passkeyLimiter.sweep();
  vaultLimiter.sweep();
}, 30 * 60 * 1000).unref?.();

server.listen(PORT, HOST, () => {
  const model = neon.describeModel();
  const agentTotal = db.count('SELECT COUNT(*) AS n FROM agents');
  const integrationTotal = db.count('SELECT COUNT(*) AS n FROM integrations');
  const schema = db.schemaState();
  const applied = db.migrationReport.filter((entry) => entry.state === 'applied').map((entry) => entry.version);
  console.log('');
  console.log('  ULTRON OS  ·  online');
  console.log(`  http://localhost:${PORT}`);
  console.log(`  agents: ${agentTotal} registered · integrations: ${integrationTotal} catalogued`);
  console.log(`  schema: ${schema.current || 'none'} (${schema.total} migrations${applied.length ? `, ${applied.length} applied now` : ''})`);
  console.log(`  vault:  ${vault.status().state}`);
  console.log(`  brain:  ${model.configured ? `${model.model} (configured)` : 'NOT CONFIGURED — set GEMINI_API_KEY or add the VAULT system secret'}`);
  if (interrupted) console.log(`  note:   ${interrupted} interrupted task(s) marked as stopped`);
  console.log('');
  log.info('server.started', { port: PORT, schema: schema.current, modelConfigured: model.configured });
});

function shutdown(signal) {
  console.log(`\n[ultron] ${signal} received, shutting down.`);
  jobs.stop();
  server.close(() => {
    db.closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 4000).unref?.();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  log.error('process.unhandled_rejection', { error: reason?.stack || String(reason) });
});

export { server };
