// HEALTH - separate answers to separate questions.
//
// "The process is running", "a service is initialised", "a dependency is
// reachable" and "a feature has been verified end to end" are four different
// things, and this module never merges them into one green light.
//
// /api/health        liveness plus a shallow dependency snapshot (no network call)
// /api/health/ready   readiness: can this process serve real requests right now?
// POST /api/neon/health/check  a real, live Gemini check (owner only)

import * as db from './db.mjs';
import * as neon from './neon.mjs';
import * as aegis from './aegis.mjs';
import * as sentinel from './sentinel.mjs';
import * as vault from './vault.mjs';
import * as jobs from './jobs.mjs';
import * as memory from './memory.mjs';
import * as conversations from './conversations.mjs';
import * as argon from './argon.mjs';
import * as agentspec from './agentspec.mjs';

const STARTED_AT = Date.now();

export function liveness() {
  return {
    process: 'running',
    pid: process.pid,
    node: process.version,
    startedAt: new Date(STARTED_AT).toISOString(),
    uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
  };
}

export function readiness() {
  const databaseOk = db.ping();
  const schema = db.schemaState();
  const checks = {
    process: true,
    database: databaseOk,
    migrations: schema.healthy,
  };
  const ready = checks.process && checks.database && checks.migrations;
  return {
    status: ready ? 'ready' : 'not_ready',
    checks,
    migrations: { current: schema.current, pending: schema.pending },
    checkedAt: new Date().toISOString(),
  };
}

export function snapshot() {
  const schema = db.schemaState();
  const vaultStatus = vault.status();
  const lastCall = neon.lastSuccessfulCall();

  const services = [
    {
      service: 'Database',
      state: db.ping() ? 'reachable' : 'unreachable',
      engine: 'SQLite (node:sqlite)',
      migrations: schema.current,
      pendingMigrations: schema.pending,
      note: 'Foreign keys on, WAL journal, busy timeout 5s.',
    },
    {
      service: 'NEON',
      state: neon.isConfigured() ? 'initialised' : 'not_configured',
      provider: 'Google Gemini',
      model: neon.modelName(),
      lastSuccessAt: lastCall?.created_at || null,
      verified: false,
      note: neon.isConfigured()
        ? 'A key is configured. Provider reachability is only claimed after a live check.'
        : 'No key configured.',
    },
    {
      service: 'AEGIS',
      state: 'active',
      ...aegis.securitySummary(),
      alerts: aegis.alertConfig(),
    },
    {
      service: 'SENTINEL',
      state: 'initialised',
      serverVerification: sentinel.capability().serverVerification,
      realDeviceCeremony: sentinel.capability().realDeviceCeremony,
      credentials: sentinel.credentialCount(),
    },
    {
      service: 'VAULT',
      state: vaultStatus.state,
      algorithm: vaultStatus.algorithm,
      systemSecrets: vaultStatus.systemSecrets,
      userSecrets: vaultStatus.userSecrets,
      keySeparatedFromDatabase: true,
    },
    {
      service: 'Memory',
      state: 'initialised',
      retrieval: 'keyword',
      replicated: false,
    },
    {
      service: 'Conversations',
      state: 'initialised',
      isolatedPerUser: true,
    },
    {
      service: 'Jobs',
      ...jobs.status(),
    },
  ];

  return {
    ...liveness(),
    ready: readiness(),
    services,
    verifiedEndToEnd: {
      http: 'yes — covered by the verifier',
      authentication: 'yes — covered by the verifier',
      neonsGemini: lastCall ? 'last successful call recorded' : 'never exercised (no key or no call yet)',
    },
    note: 'A reachable service is not proof that every feature behind it works. Only the verifier and recorded calls support end-to-end claims.',
  };
}

export async function deepSnapshot() {
  const base = snapshot();
  const provider = await neon.providerHealth({ force: true });
  return { ...base, provider };
}

// One honest overall state, derived from checks rather than from the page loading.
// OFFLINE beats BLOCKED beats DEGRADED beats ONLINE. A missing model key degrades
// the system; it does not pretend everything is fine, and it does not claim the
// whole system is offline either.
export function systemStatus(userId = null) {
  const ready = readiness();
  const model = neon.isConfigured();
  const vaultStatus = vault.status();
  const agents = agentspec.catalogueSummary(userId);
  const issues = [];
  let state = 'ONLINE';

  if (!ready.checks.process) {
    state = 'OFFLINE';
    issues.push('the application process is not answering');
  } else if (!ready.checks.database) {
    state = 'OFFLINE';
    issues.push('the database is unreachable');
  } else if (!ready.checks.migrations) {
    state = 'BLOCKED';
    issues.push(`pending migrations: ${ready.migrations.pending.join(', ')}`);
  } else if (vaultStatus.state !== 'ready') {
    state = 'BLOCKED';
    issues.push(`VAULT is not ready: ${vaultStatus.keyError || vaultStatus.state}`);
  }

  if (state !== 'OFFLINE' && state !== 'BLOCKED') {
    if (!model) {
      state = 'DEGRADED';
      issues.push('NEON has no Gemini key, so chat, agents and tasks cannot produce output');
    }
    const blockedAgents = agents.byStatus.BLOCKED || 0;
    if (blockedAgents === agents.total && model) {
      state = 'DEGRADED';
      issues.push('every agent is blocked by a dependency');
    }
  }

  return {
    state,
    issues,
    checkedAt: new Date().toISOString(),
    checks: {
      process: ready.checks.process,
      database: ready.checks.database,
      migrations: ready.checks.migrations,
      vault: vaultStatus.state === 'ready',
      neon: model,
      argon: 'initialised',
      aegis: 'active',
      agents: 'registered',
      integrations: 'catalogue only',
    },
    detail: {
      readiness: ready,
      model: { configured: model, provider: 'Google Gemini', model: neon.modelName() },
      argon: argon.engineState(),
      executionStates: argon.executionStats(userId),
      agents: agents.byStatus,
      vault: { state: vaultStatus.state, algorithm: vaultStatus.algorithm },
      sentinel: sentinel.capability(),
    },
    note: 'ONLINE means the process, database, migrations and vault are ready and a model is configured. DEGRADED means something needed for real work is missing.',
  };
}

export function userServices(userId) {
  return {
    memory: memory.memoryStatus(userId),
    conversations: conversations.conversationStatus(userId),
    aegis: aegis.aegisStatus({ userId }),
  };
}
