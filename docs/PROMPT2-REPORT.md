# ULTRON OS — Prompt 2 report

Backend foundation, database, identity, security and NEON intelligence.

Date: 2026-12-02
Scope: continuation of the existing repository. No redesign, no page removed, no
navigation changed. The interface shell, screens, styles and client logic are the
same files as after Prompt 1; one panel was added to the existing Status screen.

Status vocabulary used throughout:

- **IMPLEMENTED AND VERIFIED** — built, and a named check passed against it.
- **IMPLEMENTED BUT UNVERIFIED** — built, but the proof needs something this
  environment does not have (a key, a device, a domain).
- **PARTIALLY IMPLEMENTED** — some of the behaviour is real; the rest is missing.
- **NOT IMPLEMENTED** — no code exists.
- **BLOCKED** — cannot proceed without an external action.
- **FAILED** — attempted and did not work.

---

## 1. Backend architecture audit

The server is still one Node process, `node:http` + `node:sqlite`, zero
dependencies, no build step. Prompt 1's structure was kept and the missing
foundations were added as separate modules rather than a framework change:

| Concern | Where it lives now | State |
| --- | --- | --- |
| Routing | `server.mjs`, table-driven, `/api/v1/…` aliases `/api/…` | working |
| Response contract | success = resource, failure = `{ error: { code, message, requestId } }` | working, documented in `docs/API.md` |
| Input validation | per-route, explicit, bounded lengths and enums | working |
| Output serialisation | explicit view builders (`sessionView`, `taskView`, memory rows) | working |
| Central error handling | one catch in the request handler, status + code + correlation id | working |
| Structured logging | `logging.mjs`, JSON lines, redaction, level filter | working |
| Request correlation | `x-request-id` accepted or generated, echoed, logged, returned in errors | verified |
| Transactions | `db.tx()`; chat message pairs, registration, password change, conversation deletion | verified (rollback probe) |
| Connection handling | one SQLite handle, WAL, `busy_timeout=5000`, foreign keys on | working |
| Background jobs | `jobs.mjs`, durable rows, worker loop, retries with backoff | verified |
| Health / readiness | `health.mjs`, `/api/health`, `/api/health/ready`, `/api/health/detail` | verified |
| Dependency checks | per-service state in health and status | working |
| Migrations | `migrations.mjs`, ledger, transactions, reversible where SQLite allows | verified |
| Indexes / constraints | added on every new table and hot query path | verified |
| Pagination / filtering / sorting | audit, memories, conversations, security events | verified |

Deliberately unchanged: the database engine, the framework (there is none), the
route names the existing client calls, and the SSE task stream.

## 2. Database and migration report

Six migrations, applied in order, each inside its own transaction and recorded in
`schema_migrations` with a checksum. `001` is the baseline that earlier builds
created inline; it uses `IF NOT EXISTS`, so upgrading a live install records what
already exists and adds only what is missing.

| Version | Name | Change |
| --- | --- | --- |
| 001 | baseline | The 12 original tables and their indexes |
| 002 | identity_security_aegis_sentinel | `users.email_verified/last_login_at/disabled_at`; `sessions.revoked_at/last_seen_at/ip/label`; `security_events`; `webauthn_credentials`; `webauthn_challenges` |
| 003 | vault_secrets | `vault_secrets` (unique per scope + name + owner), `vault_access_log` |
| 004 | neon_conversations_and_execution_metadata | `conversations`; `messages.conversation_id`; `model_calls.provider/request_id/retry_count/error_class/finished_at` |
| 005 | memory_scopes_provenance_retention | `memories.updated_at/scope/pinned/status/expires_at/provenance`, backfilled |
| 006 | background_jobs | `jobs` with attempts, backoff, error and timestamps |

**Upgrade evidence.** The migrations were first run against a copy of the real
database (`ultron.db` + WAL) on a separate port:

```
users-before: 1   memories-before: 0   tables-before: 12
ready: {"status":"ready","migrations":{"current":"006","pending":[]}}
users-after:  1   owner: epejuwon@gmail.com   tables-after: 20
migrations: 001,002,003,004,005,006
```

The real database was then upgraded in place by restarting the server. It still
holds exactly one user (owner `epejuwon@gmail.com`) and zero memories; nothing was
deleted or reset. Rollback of a failed transaction and foreign-key enforcement
are covered by a probe in the verifier (`a failed transaction rolls back and
foreign keys are enforced`).

No duplicate tables were created. `messages` was extended with
`conversation_id` rather than replaced, so existing chat history is adopted by the
default conversation without being rewritten.

Sensitive data: password hashes and salts stay in `users`; secrets never enter
`ultron.db` in plaintext; the vault key is outside the database.

## 3. Authentication and access control report

- Password sign-in with scrypt, per-user salt, 10–200 character bounds.
- Sessions: 32-byte random id, `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS,
  30-day expiry. A session is live only if unrevoked, unexpired and the account is
  not disabled. `last_seen_at` is written at most every five minutes.
- Session revocation: `GET /api/auth/sessions`, `DELETE /api/auth/sessions/:id`,
  `POST /api/auth/logout-all`. Revocation takes effect on the next request
  (verified).
- Password change requires the current password, revokes every other session and
  rejects the old password afterwards (verified).
- Roles: `owner` (all permissions) and `member` (own resources only). Permission
  checks are explicit in each handler through `aegis.requirePermission`; a hidden
  button is never the control. Owner-only operations verified: job control,
  system secrets, vault access log, incident resolution, cross-account sessions.
- Registration: first account becomes owner; later accounts need
  `ULTRON_INVITE_CODE`.
- Rate limiting: login/registration per IP, chat per user, passkey and vault
  operations separately. A limited request is also recorded as a security event.
- Authentication audit: `auth.register`, `auth.login`, `auth.login_failed`,
  `auth.logout`, `auth.logout_all`, `auth.session_revoked`,
  `auth.password_changed`, `auth.login_passkey`.
- Email verification: **NOT IMPLEMENTED** — no mail provider is configured. The
  account carries `email_verified = 0` and `/api/me` says so.
- Account disabling exists in the schema and is enforced at sign-in/session
  check, but there is no administrative endpoint to disable an account yet
  (**PARTIALLY IMPLEMENTED**).
- Password reset: **NOT IMPLEMENTED** (same mail dependency).

## 4. AEGIS implementation report

AEGIS is now the security control plane, not just a helper:

- **Central collection** — `security_events` with category, type, severity
  (`info…critical`), outcome, subject, detail, IP, session and request id.
- **Four distinct states** — `detected` (observed), `confirmed` (incident),
  `blocked` (operation stopped), `resolved` (reviewed and closed). The API keeps
  them separate; there is no collapsed score.
- **Permissions** — one matrix, enforced server-side.
- **Policy** — approval effects (`publish`, `spend`, `delete`, `send`), revocable
  sessions, audited secret access, passkey replay protection.
- **Detection** — repeated failed sign-ins from one address, and one account
  appearing from many addresses in a window, both computed from recorded events.
- **Alerts** — recorded with the event; delivery requires
  `ULTRON_SECURITY_ALERT_WEBHOOK`. None is configured here, so nothing is sent
  anywhere and the API says so.
- **Incidents** — recorded with `confirmed`; resolution is owner-only and stores
  who resolved it and why.
- **Integration** — SENTINEL and VAULT both write into AEGIS; ARGON and auth use
  its redaction and rate limiting.

Honesty: AEGIS **does not scan** for vulnerabilities and returns no security
score. `GET /api/security` states: "No vulnerability scan has been run in this
build. Every finding here is an event the running system actually observed."

Status: **IMPLEMENTED AND VERIFIED** for collection, classification, permission
enforcement, scoping, suspicious-activity detection and incident resolution.
Alert delivery is **IMPLEMENTED BUT UNVERIFIED** (no webhook configured).

## 5. SENTINEL implementation report

Server-side WebAuthn is real, not simulated:

- challenge issued per attempt, 32 random bytes, 5-minute expiry, single use,
  bound to a purpose (`register` / `authenticate`) and to the account;
- `clientDataJSON` parsed and its `type`, `challenge` and `origin` checked;
- RP ID hash compared against `sha256(rpId)` with a timing-safe compare;
- attestation object and COSE key decoded with a small CBOR reader;
- ES256 and RS256 public keys stored as JWK; registration is refused for a key
  that could not later verify a signature;
- assertion signature verified over `authData || sha256(clientDataJSON)`;
- sign counter enforced monotonically, with a `blocked` security event on a
  suspected replay;
- credentials list and revoke per account.

Capability response is explicit: `serverVerification: "implemented"`,
`realDeviceCeremony: "unverified"`, `attestationValidation: "not_applied
(attestation: none requested)"`.

Evidence: the verifier registers a credential generated by a **software
authenticator**, signs in with a real ECDSA signature, and confirms that a
tampered RP ID, a forged signature, a replayed assertion and a revoked credential
are all refused.

What is still missing: a real hardware/platform passkey ceremony. It needs an
authenticator, a browser on a secure origin (`https://` or `localhost`), a
registrable domain with `ULTRON_RP_ID` set, and a person present. Until that is
done in a browser, passkeys are **IMPLEMENTED BUT UNVERIFIED** on real devices —
**BLOCKED** on hardware, not on code.

Email verification and recovery codes are **NOT IMPLEMENTED**.

## 6. VAULT implementation report

- AES-256-GCM with a fresh 12-byte IV per write and the authentication tag stored
  alongside the ciphertext.
- The owner id and secret name are passed as additional authenticated data, so a
  copied row cannot be decrypted under another owner or name.
- The master key is 32 random bytes, read from `ULTRON_VAULT_KEY` (base64) or from
  a key file created mode 0600 inside a 0700 directory
  (`ULTRON_VAULT_KEY_FILE`, default `./.ultron/vault.key`). It is never stored in
  the database. The key file is git-ignored.
- A key file that is readable by other users is refused at load time.
- Names are validated; values are never listed, logged or returned to a browser.
  Reads happen only inside the server, and every access is written to
  `vault_access_log`.
- Rotation re-encrypts with a fresh IV and an optional new value; deletion and
  scope separation (`user` vs system) are supported.
- NEON resolves the Gemini key from VAULT first, then the environment. The
  registry marks the Gemini integration `live` only when a key genuinely exists.

Evidence: verifier checks that the stored ciphertext does not contain the
plaintext, that IV and tag lengths are correct, that a value round-trips through
decryption in a separate process, that rotation changes the ciphertext, that a
member cannot see system secret names, and that access is logged.

Status: **IMPLEMENTED AND VERIFIED**, with master-key rotation across all
existing rows still **NOT IMPLEMENTED** (each secret can be rotated
individually; the key version column is in place).

## 7. NEON implementation report

NEON owns intelligence and model interaction; ARGON keeps orchestration and
execution. They were not merged.

- Provider: Google Gemini, `https://generativelanguage.googleapis.com/v1beta/models`,
  configured by `GEMINI_API_KEY` (environment) or the VAULT system secret
  `GEMINI_API_KEY`.
- Model: `ULTRON_MODEL`, default `gemini-2.5-flash`.
- Request validation: non-empty prompt, syntactically valid model identifier.
- Model validation against the provider's live list: `providerHealth()` fetches
  the model list and reports `ok` or `model_missing`. It never assumes an
  identifier is valid.
- Timeout: `ULTRON_MODEL_TIMEOUT_MS`, default 90 s, enforced with `AbortController`.
- Retries: transient statuses (429/5xx) and network errors, `ULTRON_MODEL_RETRIES`
  default 2, exponential backoff capped at 4 s. 400/401/404 are not retried.
- Error classification and execution metadata: provider, model, start and finish
  time, latency, success, token usage where available, retry count, error class,
  request correlation id. Prompt text is **not** stored.
- No silent substitution: `fallbackPolicy: "none"`. A failure returns
  `NOT_CONFIGURED`, `RATE_LIMITED`, `MODEL_ERROR`, `EMPTY_RESPONSE`,
  `MODEL_TIMEOUT`, `MODEL_UNREACHABLE` or `INVALID_MODEL`, and is recorded as a
  AEGIS event.
- Conversation continuity: per-user conversations, bounded context (24 messages
  or 12,000 characters), titles from the first user message, rename, archive,
  transactional deletion, `404` for another user's conversation.

Evidence (against a **local stub that speaks the Gemini contract**, not Google):
successful reply labelled simulated; continuity sends the earlier turn back;
metadata recorded with provider and retry count and no prompt text; transient 503
retried then succeeded; malformed reply → `502 EMPTY_RESPONSE`; provider 500 →
`502 MODEL_ERROR` with no fabricated reply; slow provider → `504 MODEL_TIMEOUT`;
health check validates the configured model against the returned list.

## 8. Gemini live verification result

**BLOCKED.** No `GEMINI_API_KEY` exists in this environment, and no live call was
made. The report does not claim one. `GET /api/neon` reports
`configured: false`, `provider: "Google Gemini"`, `fallbackPolicy: "none"`, and
`POST /api/neon/health/check` returns `status: "not_configured"`.

To complete it: set `GEMINI_API_KEY` in the server environment (or store it in
VAULT as the system secret `GEMINI_API_KEY`), restart, then call
`POST /api/neon/health/check` and send one chat message. `ULTRON_MODEL` must be a
model the key can use; the health check lists them.

## 9. Memory implementation report

- Scopes: `preference`, `project`, `fact`, `summary`, `note`. The current
  conversation is separate and is never copied into memory automatically.
- Provenance: every record stores where it came from (`user-entered`, `legacy`,
  or the producing source).
- Review and correction: list with filters and sorting, update title/content/
  scope/pin/status/expiry, delete one, delete all.
- Retention: optional `expires_at`; a durable background job archives expired
  records. It archives; it does not delete.
- Secret exclusion: content matching a credential pattern is refused with
  `400 SECRET_REFUSED` before it is stored.
- Retrieval: keyword scoring over the owner's own active records, pinned records
  weighted. This is described as keyword retrieval, not semantic search.
- Isolation: every query is filtered by `user_id`; a member sees zero of the
  owner's records (verified).
- Drive replication: **NOT IMPLEMENTED**. `memoryStatus()` and the Memory screen
  both say memory is local to this deployment.

Status: **IMPLEMENTED AND VERIFIED** for storage, scoping, provenance, update,
deletion, retention and secret refusal. Embedding-based retrieval is **NOT
IMPLEMENTED**.

## 10. API contract documentation

Full contract, including paths, request and response shapes, authentication,
permissions, error codes and the SSE event contract: `docs/API.md`. A summary is
also in the README. Versioning is additive: `/api/v1/<route>` resolves to
`/api/<route>`, so the existing client is untouched.

## 11. Security test results

All from `node verify.mjs` (exit 0):

```
PASS  private routes refuse a signed-out visitor
PASS  cross-origin state change is rejected
PASS  a same-origin request through a rewriting proxy is accepted
PASS  path traversal cannot read server source
PASS  a malformed cookie does not break the request
PASS  revoking a session blocks it immediately
PASS  a member cannot use owner-only administrative routes
PASS  failed sign-ins are recorded as security events
PASS  VAULT stores a secret without ever returning its value
PASS  the stored ciphertext is not the plaintext
PASS  a secret round-trips through decryption in a separate process
PASS  a user and system secret are separated by scope
PASS  rotating a secret changes its ciphertext
PASS  secret access is audited
PASS  VAULT refuses a badly named secret
PASS  AEGIS reports scoped state without inventing a score
PASS  SENTINEL states its real capability
PASS  a passkey registers only when its response verifies
PASS  a passkey assertion signs in and creates a session
PASS  a replayed assertion is refused
PASS  a forged assertion signature is refused
PASS  a revoked passkey cannot sign in
PASS  changing the password revokes other sessions and rejects the old one
PASS  wrong current password cannot change the password
PASS  logout-all revokes the sessions
```

Not covered here: live Gemini credentials, a real-device passkey ceremony, mail
verification, and a vulnerability scan (no scanner exists).

## 12. Backend test results

```
PASS  health reports readiness and a closed migration set
PASS  health detail needs a session and lists migrations and services
PASS  an unknown API route returns JSON with a correlation id
PASS  a caller-supplied request id is echoed back
PASS  /api/v1 is the same contract as /api
PASS  the audit endpoint paginates with a total
PASS  a failed transaction rolls back and foreign keys are enforced
PASS  the background job queue is running and visible
PASS  the retention job archives an expired memory
PASS  conversations are created, listed and renamed
PASS  a member cannot read another user's conversation
PASS  the last conversation cannot be deleted
PASS  memory keeps scope and provenance and refuses secrets
PASS  memory can be updated, filtered and deleted
```

NEON contract checks (local stub, not Google):

```
PASS  chat without a key reports NOT_CONFIGURED and invents nothing
PASS  NEON declares Gemini as its only provider and no fallback
PASS  a provider health check without a key says not configured
PASS  a configured provider answers, labelled as simulated
PASS  conversation continuity sends the earlier turn back to the model
PASS  model execution metadata is recorded
PASS  the provider is retried on a transient failure
PASS  a malformed provider reply is reported, not fabricated
PASS  a provider error is returned and never replaced by another provider
PASS  a provider timeout is reported as a timeout
PASS  a live provider health check validates the configured model
```

## 13. Regression test results

The 18 Prompt 1 checks still pass unchanged, including the UI shell, CSP,
malformed-cookie handling, path traversal, role-scoped audit, page-registry
counts and the honest `501` on an integration connect. Overall result:

```
67 of 67 checks passed
verify-exit=0
```

Two defects were found by these tests and fixed:

1. `PATCH` request bodies were never read, so memory updates and conversation
   renames returned `400`. Now `POST`, `PATCH` and `PUT` all parse a body.
2. Provider failures with a retryable HTTP status were reclassified as
   `MODEL_UNREACHABLE` by the retry catch, hiding `EMPTY_RESPONSE` and
   `MODEL_ERROR`. A `ModelError` raised inside the attempt now propagates
   unchanged.

## 14. Files changed

New:

- `migrations.mjs` — versioned, transactional, reversible migrations + ledger
- `logging.mjs` — structured JSON logs, correlation, redaction, levels
- `vault.mjs` — AES-256-GCM secret store, key management, rotation, access log
- `sentinel.mjs` — WebAuthn registration and assertion verification
- `memory.mjs` — scoped memory, provenance, retention, secret refusal
- `conversations.mjs` — per-user continuity and bounded context
- `jobs.mjs` — durable job queue and worker
- `health.mjs` — liveness, readiness, service snapshots
- `docs/API.md` — API contract
- `docs/PROMPT2-REPORT.md` — this report

Rewritten:

- `db.mjs` — now opens the database and applies migrations instead of owning DDL
- `server.mjs` — correlation ids, structured logging, versioned routes, sessions,
  AEGIS/SENTINEL/VAULT/NEON/conversation/memory/job/health endpoints, PATCH bodies,
  expanded status
- `aegis.mjs` — permissions, security events, anomalies, incidents, alerts, policy
- `verify.mjs` — 67 checks, second server, local provider stub, software authenticator

Updated:

- `neon.mjs` — VAULT-backed key, retries, classification, metadata, health check,
  configurable endpoint/timeout
- `registry.mjs` — Gemini `live` reflects the real key source
- `public/app.js` — one "Backend services" panel on the existing Status screen
- `README.md` — modules, environment variables, endpoints, verification count, limits
- `.gitignore` — `.ultron/`, `*.key`

Not changed: `public/index.html`, `public/styles.css`, `argon.mjs`, `pages.mjs`,
`package.json` scripts, navigation, routes, layout, typography, colours.

## 15. Migrations added or changed

Added: `001` baseline (recorded, not re-created), `002`, `003`, `004`, `005`,
`006` as listed in section 2. No existing migration was edited and no table was
dropped.

## 16. Remaining blockers and required external actions

1. **Gemini live verification — BLOCKED.** Needs `GEMINI_API_KEY` in the server
   environment, or the VAULT system secret `GEMINI_API_KEY`. Then restart and run
   `POST /api/neon/health/check`.
2. **Real passkey ceremony — BLOCKED.** Needs a browser with WebAuthn on a secure
   origin, a platform or hardware authenticator, `ULTRON_RP_ID` set to the served
   domain, and a person to complete the prompt.
3. **Email verification and password reset — NOT IMPLEMENTED.** Needs a mail
   provider and credentials.
4. **Security alert delivery — UNVERIFIED.** Needs `ULTRON_SECURITY_ALERT_WEBHOOK`
   to an endpoint you control.
5. **Integration connectors — NOT IMPLEMENTED.** Needs OAuth applications and
   redirect URIs per provider. The catalogue stays honest until then.
6. **Google Drive memory replication — NOT IMPLEMENTED.** Needs a Drive OAuth
   client and a linked account.
7. **Vulnerability scanning — NOT IMPLEMENTED.** AEGIS observes; it does not scan.
   No security score is produced.
8. **Master-key rotation for the whole vault — NOT IMPLEMENTED.** Per-secret
   rotation works.
9. **Account administration — PARTIALLY IMPLEMENTED.** Disabling is enforced but
   has no HTTP endpoint.

## 17. Capability status register

| Capability | Subsystem | Status | Evidence / blocker |
| --- | --- | --- | --- |
| Versioned migrations + ledger | Database | IMPLEMENTED AND VERIFIED | upgrade of a copy; migration probe 001–006 |
| Transaction rollback | Database | IMPLEMENTED AND VERIFIED | rollback probe |
| Foreign keys | Database | IMPLEMENTED AND VERIFIED | FK probe |
| Readiness / liveness | Backend | IMPLEMENTED AND VERIFIED | health checks |
| Request correlation + JSON logs | Backend | IMPLEMENTED AND VERIFIED | echo + error id check |
| Pagination / filtering / sorting | Backend | IMPLEMENTED AND VERIFIED | audit, memory, security checks |
| Durable job queue + retries | Backend | IMPLEMENTED AND VERIFIED | queue visible; retention job ran |
| Session list / revoke / revoke-all | Identity | IMPLEMENTED AND VERIFIED | revocation and logout-all checks |
| Password change with revocation | Identity | IMPLEMENTED AND VERIFIED | password change check |
| RBAC / permission enforcement | Identity | IMPLEMENTED AND VERIFIED | member 403 checks |
| Email verification | Identity | NOT IMPLEMENTED | no mail provider |
| Password reset | Identity | NOT IMPLEMENTED | no mail provider |
| Account disable administration | Identity | PARTIALLY IMPLEMENTED | enforced, not exposed |
| Security event collection | AEGIS | IMPLEMENTED AND VERIFIED | failed sign-in event |
| Risk/suspicious-activity detection | AEGIS | IMPLEMENTED AND VERIFIED | computed from events |
| Security alert delivery | AEGIS | IMPLEMENTED BUT UNVERIFIED | no webhook configured |
| Incident resolution | AEGIS | IMPLEMENTED AND VERIFIED | owner-only, unknown → 404 |
| Vulnerability scanning / score | AEGIS | NOT IMPLEMENTED | explicitly not claimed |
| Passkey server verification | SENTINEL | IMPLEMENTED AND VERIFIED | software authenticator |
| Real-device passkey ceremony | SENTINEL | BLOCKED | needs device + secure origin + RP ID |
| Secret encryption at rest | VAULT | IMPLEMENTED AND VERIFIED | ciphertext and round-trip checks |
| Secret rotation (per secret) | VAULT | IMPLEMENTED AND VERIFIED | ciphertext changed |
| Vault-wide key rotation | VAULT | NOT IMPLEMENTED | per-secret rotation only |
| Secret access auditing | VAULT | IMPLEMENTED AND VERIFIED | access log check |
| Gemini request/retry/timeout/classification | NEON | IMPLEMENTED AND VERIFIED | local provider stub |
| Live Gemini call | NEON | BLOCKED | no API key |
| Model identifier validation | NEON | IMPLEMENTED AND VERIFIED | health check against model list |
| No silent provider fallback | NEON | IMPLEMENTED AND VERIFIED | failure returns, no reply |
| Conversation continuity | NEON | IMPLEMENTED AND VERIFIED | stub context echo |
| Conversation isolation | NEON | IMPLEMENTED AND VERIFIED | cross-account 404 |
| Model execution metadata | NEON | IMPLEMENTED AND VERIFIED | provider, retry, no prompt |
| Memory scopes + provenance | Memory | IMPLEMENTED AND VERIFIED | create/update checks |
| Memory retention job | Memory | IMPLEMENTED AND VERIFIED | archived expired note |
| Memory secret exclusion | Memory | IMPLEMENTED AND VERIFIED | SECRET_REFUSED |
| Semantic retrieval | Memory | NOT IMPLEMENTED | keyword only |
| Drive replication | Memory | NOT IMPLEMENTED | honestly reported |
| Integration connectors | Integrations | NOT IMPLEMENTED | honest 501 |
| Agent execution | ARGON | IMPLEMENTED BUT UNVERIFIED | needs a Gemini key |
