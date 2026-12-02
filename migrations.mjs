// MIGRATIONS - the only place the database shape changes.
//
// Rules this file exists to enforce:
//   * every change is versioned, ordered and recorded in schema_migrations;
//   * each step runs inside a transaction, so a failure leaves nothing half done;
//   * existing data is never dropped to make a migration easier;
//   * every step has a down() where SQLite allows it, so a bad change can be undone.
//
// The first migration is the baseline that earlier builds created inline. It is
// written with IF NOT EXISTS and is safe to run against an existing database, so
// upgrading a live install only records what is already there and adds what is
// missing. Nothing is reset and no row is deleted.

import { createHash } from 'node:crypto';

const BASELINE = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  salt          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'member',
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS agents (
  slug       TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  division   TEXT NOT NULL,
  role       TEXT NOT NULL,
  capability TEXT NOT NULL,
  mode       TEXT NOT NULL,
  status     TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS integrations (
  slug         TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  category     TEXT NOT NULL,
  description  TEXT NOT NULL,
  status       TEXT NOT NULL,
  account      TEXT,
  connected_at TEXT,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL,
  source     TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id);

CREATE TABLE IF NOT EXISTS messages (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_user ON messages(user_id, created_at);

CREATE TABLE IF NOT EXISTS tasks (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  prompt     TEXT NOT NULL,
  agent_slug TEXT,
  status     TEXT NOT NULL,
  outcome    TEXT,
  plan_json  TEXT,
  result     TEXT,
  error      TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(user_id);

CREATE TABLE IF NOT EXISTS task_steps (
  id            TEXT PRIMARY KEY,
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  seq           INTEGER NOT NULL,
  agent_slug    TEXT NOT NULL,
  agent_name    TEXT NOT NULL,
  title         TEXT NOT NULL,
  kind          TEXT NOT NULL,
  effect        TEXT NOT NULL,
  detail        TEXT NOT NULL,
  status        TEXT NOT NULL,
  output        TEXT,
  error         TEXT,
  started_at    TEXT,
  finished_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_steps_task ON task_steps(task_id);

CREATE TABLE IF NOT EXISTS task_events (
  id         TEXT PRIMARY KEY,
  task_id    TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_task ON task_events(task_id, seq);

CREATE TABLE IF NOT EXISTS approvals (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  step_id     TEXT NOT NULL,
  action      TEXT NOT NULL,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL,
  decided_by  TEXT,
  decided_at  TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);

CREATE TABLE IF NOT EXISTS model_calls (
  id                TEXT PRIMARY KEY,
  user_id           TEXT,
  task_id           TEXT,
  model             TEXT NOT NULL,
  ok                INTEGER NOT NULL,
  latency_ms        INTEGER NOT NULL,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  error             TEXT,
  created_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         TEXT PRIMARY KEY,
  user_id    TEXT,
  action     TEXT NOT NULL,
  subject    TEXT,
  meta       TEXT,
  ip         TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
`;

function columns(database, table) {
  try {
    return database.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
  } catch {
    return [];
  }
}

function addColumn(database, table, column, definition) {
  if (columns(database, table).includes(column)) return;
  database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function dropColumn(database, table, column) {
  if (!columns(database, table).includes(column)) return;
  try { database.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`); } catch { /* indexed or in use: leave it */ }
}

function tableExists(database, table) {
  return Boolean(
    database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
  );
}

export const MIGRATIONS = [
  {
    version: '001',
    name: 'baseline',
    up(database) {
      database.exec(BASELINE);
    },
    down(database) {
      for (const table of [
        'audit_log', 'model_calls', 'approvals', 'task_events', 'task_steps', 'tasks',
        'messages', 'memories', 'integrations', 'agents', 'sessions', 'users',
      ]) {
        database.exec(`DROP TABLE IF EXISTS ${table}`);
      }
    },
  },
  {
    version: '002',
    name: 'identity_security_aegis_sentinel',
    up(database) {
      // Users: verification and account state. Existing rows stay valid.
      addColumn(database, 'users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0');
      addColumn(database, 'users', 'last_login_at', 'TEXT');
      addColumn(database, 'users', 'disabled_at', 'TEXT');

      // Sessions: revocation, activity and device context.
      addColumn(database, 'sessions', 'revoked_at', 'TEXT');
      addColumn(database, 'sessions', 'last_seen_at', 'TEXT');
      addColumn(database, 'sessions', 'ip', 'TEXT');
      addColumn(database, 'sessions', 'label', 'TEXT');
      database.exec('CREATE INDEX IF NOT EXISTS idx_sessions_live ON sessions(user_id, revoked_at, expires_at)');

      // AEGIS: every security-relevant thing the system observed.
      database.exec(`
        CREATE TABLE IF NOT EXISTS security_events (
          id         TEXT PRIMARY KEY,
          user_id    TEXT,
          session_id TEXT,
          category   TEXT NOT NULL,
          type       TEXT NOT NULL,
          severity   TEXT NOT NULL,
          outcome    TEXT NOT NULL,
          subject    TEXT,
          detail     TEXT,
          ip         TEXT,
          request_id TEXT,
          resolved_at TEXT,
          resolved_by TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_security_created ON security_events(created_at);
        CREATE INDEX IF NOT EXISTS idx_security_user ON security_events(user_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_security_severity ON security_events(severity, created_at);
        CREATE INDEX IF NOT EXISTS idx_security_type ON security_events(type, created_at);
      `);

      // SENTINEL: server-side WebAuthn credentials and one-time challenges.
      database.exec(`
        CREATE TABLE IF NOT EXISTS webauthn_credentials (
          id           TEXT PRIMARY KEY,
          user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          public_key   TEXT NOT NULL,
          alg          INTEGER NOT NULL,
          sign_count   INTEGER NOT NULL DEFAULT 0,
          label        TEXT,
          transports   TEXT,
          created_at   TEXT NOT NULL,
          last_used_at TEXT,
          revoked_at   TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_webauthn_user ON webauthn_credentials(user_id);

        CREATE TABLE IF NOT EXISTS webauthn_challenges (
          challenge  TEXT PRIMARY KEY,
          user_id    TEXT,
          kind       TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          used_at    TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_webauthn_challenge_expiry ON webauthn_challenges(expires_at);
      `);
    },
    down(database) {
      database.exec('DROP TABLE IF EXISTS webauthn_challenges');
      database.exec('DROP TABLE IF EXISTS webauthn_credentials');
      database.exec('DROP TABLE IF EXISTS security_events');
      for (const column of ['email_verified', 'last_login_at', 'disabled_at']) dropColumn(database, 'users', column);
      for (const column of ['revoked_at', 'last_seen_at', 'ip', 'label']) dropColumn(database, 'sessions', column);
    },
  },
  {
    version: '003',
    name: 'vault_secrets',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS vault_secrets (
          id          TEXT PRIMARY KEY,
          user_id     TEXT,
          scope       TEXT NOT NULL,
          name        TEXT NOT NULL,
          ciphertext  TEXT NOT NULL,
          iv          TEXT NOT NULL,
          tag         TEXT NOT NULL,
          key_version INTEGER NOT NULL DEFAULT 1,
          created_at  TEXT NOT NULL,
          updated_at  TEXT NOT NULL,
          rotated_at  TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_vault_name ON vault_secrets(scope, name, IFNULL(user_id, ''));

        CREATE TABLE IF NOT EXISTS vault_access_log (
          id         TEXT PRIMARY KEY,
          user_id    TEXT,
          name       TEXT NOT NULL,
          action     TEXT NOT NULL,
          allowed    INTEGER NOT NULL,
          ip         TEXT,
          request_id TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_vault_access ON vault_access_log(created_at);
      `);
    },
    down(database) {
      database.exec('DROP TABLE IF EXISTS vault_access_log');
      database.exec('DROP TABLE IF EXISTS vault_secrets');
    },
  },
  {
    version: '004',
    name: 'neon_conversations_and_execution_metadata',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS conversations (
          id              TEXT PRIMARY KEY,
          user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title           TEXT NOT NULL,
          status          TEXT NOT NULL DEFAULT 'active',
          summary         TEXT,
          created_at      TEXT NOT NULL,
          updated_at      TEXT NOT NULL,
          last_message_at TEXT,
          archived_at     TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, status, updated_at);
      `);
      addColumn(database, 'messages', 'conversation_id', 'TEXT');
      database.exec('CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at)');

      // Model execution metadata. The prompt text itself is deliberately not stored.
      addColumn(database, 'model_calls', 'provider', 'TEXT');
      addColumn(database, 'model_calls', 'request_id', 'TEXT');
      addColumn(database, 'model_calls', 'retry_count', 'INTEGER');
      addColumn(database, 'model_calls', 'error_class', 'TEXT');
      addColumn(database, 'model_calls', 'finished_at', 'TEXT');
    },
    down(database) {
      for (const column of ['provider', 'request_id', 'retry_count', 'error_class', 'finished_at']) {
        dropColumn(database, 'model_calls', column);
      }
      dropColumn(database, 'messages', 'conversation_id');
      database.exec('DROP TABLE IF EXISTS conversations');
    },
  },
  {
    version: '005',
    name: 'memory_scopes_provenance_retention',
    up(database) {
      // Existing memories keep their content. Scope and provenance are added and
      // backfilled so nothing becomes unreadable.
      addColumn(database, 'memories', 'updated_at', 'TEXT');
      addColumn(database, 'memories', 'scope', "TEXT NOT NULL DEFAULT 'preference'");
      addColumn(database, 'memories', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
      addColumn(database, 'memories', 'status', "TEXT NOT NULL DEFAULT 'active'");
      addColumn(database, 'memories', 'expires_at', 'TEXT');
      addColumn(database, 'memories', 'provenance', 'TEXT');
      database.exec("UPDATE memories SET updated_at = created_at WHERE updated_at IS NULL");
      database.exec("UPDATE memories SET provenance = 'legacy:user-entered' WHERE provenance IS NULL");
      database.exec('CREATE INDEX IF NOT EXISTS idx_memories_live ON memories(user_id, status, scope)');
    },
    down(database) {
      for (const column of ['updated_at', 'scope', 'pinned', 'status', 'expires_at', 'provenance']) {
        dropColumn(database, 'memories', column);
      }
    },
  },
  {
    version: '006',
    name: 'background_jobs',
    up(database) {
      database.exec(`
        CREATE TABLE IF NOT EXISTS jobs (
          id           TEXT PRIMARY KEY,
          type         TEXT NOT NULL,
          payload      TEXT NOT NULL,
          status       TEXT NOT NULL,
          attempts     INTEGER NOT NULL DEFAULT 0,
          max_attempts INTEGER NOT NULL DEFAULT 3,
          run_after    TEXT NOT NULL,
          locked_at    TEXT,
          last_error   TEXT,
          created_at   TEXT NOT NULL,
          updated_at   TEXT NOT NULL,
          finished_at  TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_jobs_due ON jobs(status, run_after);
      `);
    },
    down(database) {
      database.exec('DROP TABLE IF EXISTS jobs');
    },
  },
  {
    version: '007',
    name: 'argon_dag_execution_and_agent_runs',
    up(database) {
      // ARGON: explicit execution state, verification and a final report.
      addColumn(database, 'tasks', 'execution_state', 'TEXT');
      addColumn(database, 'tasks', 'verification_json', 'TEXT');
      addColumn(database, 'tasks', 'report_json', 'TEXT');
      addColumn(database, 'tasks', 'cancelled_at', 'TEXT');

      // Dependencies, retry budget, timeout and per-step verification.
      addColumn(database, 'task_steps', 'depends_on', 'TEXT');
      addColumn(database, 'task_steps', 'attempts', 'INTEGER NOT NULL DEFAULT 0');
      addColumn(database, 'task_steps', 'max_attempts', 'INTEGER NOT NULL DEFAULT 3');
      addColumn(database, 'task_steps', 'timeout_ms', 'INTEGER');
      addColumn(database, 'task_steps', 'verification', 'TEXT');
      addColumn(database, 'task_steps', 'verified_at', 'TEXT');
      addColumn(database, 'task_steps', 'started_ms', 'INTEGER');
      addColumn(database, 'task_steps', 'finished_ms', 'INTEGER');

      // One row per agent execution attempt group, owned by the requesting user.
      database.exec(`
        CREATE TABLE IF NOT EXISTS agent_runs (
          id           TEXT PRIMARY KEY,
          user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          agent_slug   TEXT NOT NULL,
          task_id      TEXT,
          step_id      TEXT,
          input_chars  INTEGER NOT NULL DEFAULT 0,
          output_chars INTEGER NOT NULL DEFAULT 0,
          latency_ms   INTEGER,
          attempts     INTEGER NOT NULL DEFAULT 1,
          status       TEXT NOT NULL,
          verification TEXT,
          error        TEXT,
          created_at   TEXT NOT NULL,
          finished_at  TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_agent_runs_user ON agent_runs(user_id, agent_slug, created_at);
        CREATE INDEX IF NOT EXISTS idx_agent_runs_task ON agent_runs(task_id);
      `);
    },
    down(database) {
      database.exec('DROP TABLE IF EXISTS agent_runs');
      for (const column of ['depends_on', 'attempts', 'max_attempts', 'timeout_ms', 'verification', 'verified_at', 'started_ms', 'finished_ms']) {
        dropColumn(database, 'task_steps', column);
      }
      for (const column of ['execution_state', 'verification_json', 'report_json', 'cancelled_at']) {
        dropColumn(database, 'tasks', column);
      }
    },
  },
  {
    version: '008',
    name: 'personal_and_device_workspaces',
    up(database) {
      // Everything here is user-entered unless a column says otherwise. Nothing
      // records a connected account, a live price or a verified device by default.
      database.exec(`
        CREATE TABLE IF NOT EXISTS wellbeing_entries (
          id          TEXT PRIMARY KEY,
          user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind        TEXT NOT NULL,
          title       TEXT NOT NULL,
          detail      TEXT,
          metric      REAL,
          unit        TEXT,
          occurred_at TEXT NOT NULL,
          created_at  TEXT NOT NULL,
          updated_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_wellbeing_user ON wellbeing_entries(user_id, occurred_at);

        CREATE TABLE IF NOT EXISTS finance_entries (
          id          TEXT PRIMARY KEY,
          user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          kind        TEXT NOT NULL,
          label       TEXT NOT NULL,
          amount_cents INTEGER NOT NULL,
          currency    TEXT NOT NULL DEFAULT 'USD',
          category    TEXT,
          occurred_at TEXT NOT NULL,
          note        TEXT,
          origin      TEXT NOT NULL DEFAULT 'manual',
          created_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_finance_user ON finance_entries(user_id, occurred_at);

        CREATE TABLE IF NOT EXISTS shopping_items (
          id          TEXT PRIMARY KEY,
          user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name        TEXT NOT NULL,
          quantity    INTEGER NOT NULL DEFAULT 1,
          note        TEXT,
          price_cents INTEGER,
          currency    TEXT NOT NULL DEFAULT 'USD',
          source      TEXT,
          status      TEXT NOT NULL DEFAULT 'wanted',
          created_at  TEXT NOT NULL,
          updated_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_shopping_user ON shopping_items(user_id, status);

        CREATE TABLE IF NOT EXISTS market_watchlist (
          id         TEXT PRIMARY KEY,
          user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          symbol     TEXT NOT NULL,
          label      TEXT,
          note       TEXT,
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_symbol ON market_watchlist(user_id, symbol);

        CREATE TABLE IF NOT EXISTS devices (
          id               TEXT PRIMARY KEY,
          user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name             TEXT NOT NULL,
          kind             TEXT NOT NULL,
          identifier       TEXT,
          connection_state TEXT NOT NULL DEFAULT 'registered',
          verified_at      TEXT,
          last_seen_at     TEXT,
          notes            TEXT,
          created_at       TEXT NOT NULL,
          updated_at       TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);
      `);
    },
    down(database) {
      for (const table of ['devices', 'market_watchlist', 'shopping_items', 'finance_entries', 'wellbeing_entries']) {
        database.exec(`DROP TABLE IF EXISTS ${table}`);
      }
    },
  },
  {
    version: '009',
    name: 'integration_connections_cards_and_savings',
    up(database) {
      // A catalogue entry proves nothing. A connection row exists only after a
      // credential was stored, and verified_at is set only after the provider
      // itself confirmed the credential.
      database.exec(`
        CREATE TABLE IF NOT EXISTS integration_connections (
          id           TEXT PRIMARY KEY,
          user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          slug         TEXT NOT NULL,
          method       TEXT NOT NULL,
          status       TEXT NOT NULL,
          account      TEXT,
          scopes       TEXT,
          vault_name   TEXT,
          connected_at TEXT,
          verified_at  TEXT,
          last_error   TEXT,
          created_at   TEXT NOT NULL,
          updated_at   TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_integration_conn ON integration_connections(user_id, slug);

        CREATE TABLE IF NOT EXISTS oauth_states (
          id           TEXT PRIMARY KEY,
          user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          slug         TEXT NOT NULL,
          state        TEXT NOT NULL UNIQUE,
          verifier     TEXT,
          redirect_uri TEXT NOT NULL,
          created_at   TEXT NOT NULL,
          expires_at   TEXT NOT NULL,
          used_at      TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_oauth_states_user ON oauth_states(user_id, slug);

        -- Only provider-approved masked card facts are stored. There is no
        -- column for a card number, CVV, PIN or bank password, by design.
        CREATE TABLE IF NOT EXISTS payment_cards (
          id                  TEXT PRIMARY KEY,
          user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          provider            TEXT NOT NULL,
          brand               TEXT NOT NULL,
          last4               TEXT NOT NULL,
          exp_month           INTEGER,
          exp_year            INTEGER,
          currency            TEXT,
          balance_cents       INTEGER,
          balance_verified_at TEXT,
          session_ref         TEXT,
          account_ref         TEXT,
          status              TEXT NOT NULL DEFAULT 'connected',
          created_at          TEXT NOT NULL,
          updated_at          TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_cards_user ON payment_cards(user_id);

        CREATE TABLE IF NOT EXISTS savings_goals (
          id                  TEXT PRIMARY KEY,
          user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          label               TEXT NOT NULL,
          target_cents        INTEGER NOT NULL,
          saved_cents         INTEGER NOT NULL DEFAULT 0,
          currency            TEXT NOT NULL DEFAULT 'USD',
          origin              TEXT NOT NULL DEFAULT 'manual',
          provider            TEXT,
          balance_verified_at TEXT,
          created_at          TEXT NOT NULL,
          updated_at          TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_savings_user ON savings_goals(user_id);

        CREATE TABLE IF NOT EXISTS trading_sessions (
          id            TEXT PRIMARY KEY,
          user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          mode          TEXT NOT NULL,
          acknowledged  INTEGER NOT NULL DEFAULT 0,
          note          TEXT,
          created_at    TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_trading_sessions_user ON trading_sessions(user_id, created_at);
      `);
    },
    down(database) {
      for (const table of ['trading_sessions', 'savings_goals', 'payment_cards', 'oauth_states', 'integration_connections']) {
        database.exec(`DROP TABLE IF EXISTS ${table}`);
      }
    },
  },
];

function checksum(migration) {
  return createHash('sha256')
    .update(`${migration.version}:${migration.name}:${migration.up.toString()}`)
    .digest('hex')
    .slice(0, 32);
}

export function runMigrations(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      checksum   TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);

  const applied = new Map(
    database.prepare('SELECT version, checksum FROM schema_migrations').all().map((row) => [row.version, row])
  );
  const report = [];

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) {
      const recorded = applied.get(migration.version);
      report.push({
        version: migration.version,
        name: migration.name,
        state: recorded.checksum === checksum(migration) ? 'already_applied' : 'applied_checksum_changed',
      });
      continue;
    }
    database.exec('BEGIN IMMEDIATE');
    try {
      migration.up(database);
      database.prepare(
        'INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)'
      ).run(migration.version, migration.name, checksum(migration), new Date().toISOString());
      database.exec('COMMIT');
      report.push({ version: migration.version, name: migration.name, state: 'applied' });
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw new Error(`Migration ${migration.version} (${migration.name}) failed: ${error.message}`);
    }
  }

  return report;
}

export function migrationState(database) {
  let rows = [];
  try {
    rows = database.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all();
  } catch {
    return { applied: [], pending: MIGRATIONS.map((m) => m.version), current: null, healthy: false };
  }
  const appliedVersions = new Set(rows.map((row) => row.version));
  const pending = MIGRATIONS.filter((m) => !appliedVersions.has(m.version)).map((m) => m.version);
  return {
    applied: rows,
    pending,
    current: rows.length ? rows[rows.length - 1].version : null,
    total: MIGRATIONS.length,
    healthy: pending.length === 0,
  };
}

export { tableExists };
