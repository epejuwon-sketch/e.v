# ULTRON OS — API contract

Every route is same-origin JSON. The same routes are reachable under `/api/v1/…`
as `/api/…`; that prefix is additive, so existing clients are unaffected.

## Conventions

**Success** returns the resource, shaped for the screen that uses it, with the
HTTP status that matches the outcome (200, 201, 202, 204).

**Failure** always returns an envelope:

```json
{ "error": { "code": "BAD_ORIGIN", "message": "Cross-origin requests are not allowed.", "requestId": "6f1c…" } }
```

`code` is stable and safe to branch on. `message` is written for a person.
`requestId` also appears in the `x-request-id` response header and in the server
log, so a reported error can be found in the log.

**Correlation** — a caller may send `x-request-id`; it is echoed and logged. When
absent the server generates one.

**Auth** — a session is the `ultron_session` cookie (HttpOnly, SameSite=Lax,
Secure when the request arrived over HTTPS). Protected routes answer `401
SIGNED_OUT` without one. No token is accepted from a query string or body.

**Permissions** — roles map to permissions in `aegis.mjs`. The owner has `*`; a
member has only their own resources. Authorisation is checked in the route
handler, never by hiding interface elements.

**Origin** — any state change (`POST`, `PATCH`, `DELETE`) from a foreign origin is
refused with `403 BAD_ORIGIN`. `Sec-Fetch-Site: same-origin|none` is treated as
authoritative so a TLS-terminating proxy does not break same-origin requests.

**Pagination** — list routes accept `limit` and `offset` and return
`pagination: { limit, offset, page }` plus `total` where a total is cheap.

**Caching** — all API responses are `cache-control: no-store`.

## Authentication and identity

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/me` | public | `user`, `session`, `registrationOpen`, capability summary. |
| POST | `/api/auth/register` | public | First account becomes `owner`. Later accounts need `ULTRON_INVITE_CODE`. Password 10–200 chars. Sets a session cookie. |
| POST | `/api/auth/login` | public | `{ email, password }`. Same answer for unknown account, wrong password and disabled account. Failures are recorded for AEGIS. |
| POST | `/api/auth/logout` | optional | Deletes the current session and clears the cookie. |
| POST | `/api/auth/logout-all` | required | Revokes every live session for the account. |
| GET | `/api/auth/sessions` | required | Live sessions. `current: true` marks the caller's own. Owner may pass `?scope=all`. |
| DELETE | `/api/auth/sessions/:id` | required | Revokes a session. A member can only revoke their own; the owner can revoke any. |
| POST | `/api/auth/password` | required | `{ currentPassword, newPassword }`. Revokes every other session. |

Sessions are live only when they exist, are unrevoked, unexpired and belong to a
non-disabled user. `last_seen_at` is written at most every five minutes.

Email verification is **not implemented** (no mail provider is configured), and
`GET /api/me` reports it as such rather than showing a fake "verified" badge.

## Health

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/health` | public | Liveness, readiness and a sanitised service list. `503` is never returned here; see `/api/health/ready`. |
| GET | `/api/health/ready` | public | `200` when the process, database and migrations are ready, otherwise `503` with the failing checks. |
| GET | `/api/health/detail` | required | Full service snapshot including migration ledger, AEGIS counts, VAULT state and job queue. |

A service state of `initialised`, `active` or `reachable` describes a dependency,
not a verified end-to-end feature. `/api/status` repeats that distinction.

## NEON (intelligence)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/neon` | required | `describeModel()`, last successful call, 20 most recent calls. |
| POST | `/api/neon/health/check` | required | Real provider check. Without a key returns `status: "not_configured"`; with a key it lists the models the key can use and confirms the configured one is present. |

`describeModel()` includes `provider: "Google Gemini"`, `fallbackPolicy: "none"`,
the retry policy and whether the model has been verified against the provider.
The API key is resolved server-side from VAULT (`GEMINI_API_KEY` system secret)
or the environment, in that order, and is never returned.

## Chat and conversations

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/chat/messages` | required | Messages of the default conversation, plus the model description. |
| DELETE | `/api/chat/messages` | required | Clears one conversation (`?conversationId=`), default if omitted. |
| POST | `/api/chat` | required | `{ message, attachments?, conversationId? }`. Images go to Gemini as `inline_data`; text files are inlined. Returns `{ reply, model, provider, simulated, usage, latencyMs, conversationId }`. |
| GET | `/api/conversations` | required | Paginated list, newest activity first. |
| POST | `/api/conversations` | required | `{ title? }`. |
| GET | `/api/conversations/:id/messages` | required | Messages for one conversation. Foreign ids return `404`, never another user's history. |
| PATCH | `/api/conversations/:id` | required | `{ title }`. |
| DELETE | `/api/conversations/:id` | required | Removes the conversation and its messages in one transaction. The last remaining conversation cannot be deleted (`409 LAST_CONVERSATION`). |

Context sent to the model is bounded (24 messages / 12,000 characters, newest
kept first). Prompt text is not written to `model_calls`.

**Provider errors** are reported, never silently answered by another provider:
`503 NOT_CONFIGURED`, `429 RATE_LIMITED`, `502 MODEL_ERROR`, `502
EMPTY_RESPONSE`, `504 MODEL_TIMEOUT`, `502 MODEL_UNREACHABLE`, `400
INVALID_MODEL`.

`ULTRON_GEMINI_ENDPOINT` and `ULTRON_MODEL_TIMEOUT_MS` exist so a deployment can
pin a regional endpoint or a stricter timeout, and so tests can exercise the
provider contract against a local stub. The test stub is not Google.

## Memory

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/memories` | required | `?scope=&status=&sort=&limit=&offset=`. Only the caller's own records. |
| POST | `/api/memories` | required | `{ title, content, scope?, kind?, pinned?, expiresAt? }`. Content that looks like a credential is refused with `400 SECRET_REFUSED`. |
| PATCH | `/api/memories/:id` | required | Updates title, content, scope, pin, status or expiry. |
| DELETE | `/api/memories/:id` | required | Deletes one record. |
| DELETE | `/api/memories` | required | Deletes all of the caller's memory. |

Scopes are `preference`, `project`, `fact`, `summary`, `note`. Every record
carries provenance (`user-entered`, or the source that produced it). Retrieval
for chat is keyword scoring over the owner's own active records; it is not
described as semantic search because no embeddings are used.

## Tasks and approvals (unchanged contract)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/tasks` | required | Own tasks plus pending approvals. |
| POST | `/api/tasks` | required | `{ prompt, agent? }`. Planning happens inline; execution continues in the background. |
| GET | `/api/tasks/:id` | required | Own task only. |
| POST | `/api/tasks/:id/cancel` | required | Own task only. |
| GET | `/api/tasks/:id/events` | required | Server-sent events; `?after=` resumes. |
| GET | `/api/approvals` | required | `?status=pending`. |
| POST | `/api/approvals/:id/decide` | required | `{ decision: "approve" | "deny" }`. |

## Agents, pages, integrations

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/agents` | public | 60 registered agents. Registered is not running. |
| GET | `/api/integrations` | public | 40 catalogued integrations. Catalogue is not connection. |
| POST | `/api/integrations/:slug/connect` | required | `501 NO_CONNECTOR` — no connector exists in this build; nothing is stored. |
| POST | `/api/integrations/:slug/disconnect` | required | Resets the catalogue entry. |
| GET | `/api/pages` | public | 112 approved slots, only page 112 identified. |
| GET | `/api/status` | public | System, model, page summary, service states, recent model calls. |
| GET | `/api/audit` | required | Owner sees all entries, a member only their own. Paginated. |

## AEGIS (security control plane)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/security` | required | Summary, policy, alert configuration, 20 most recent events. Owner: all accounts. Member: own events only. |
| GET | `/api/security/events` | required | `?severity=&type=&limit=`. Scoped by role. |
| POST | `/api/security/incidents/:id/resolve` | owner | `{ note? }`. Marks a confirmed event resolved. |

Event fields: `category`, `type`, `severity` (`info|low|medium|high|critical`),
`outcome` (`detected|confirmed|blocked|allowed|resolved`), `subject`, `detail`,
`ip`, `request_id`, `resolved_at`, `resolved_by`.

The four states are kept distinct on purpose: **detected** means observed,
**confirmed** means an incident, **blocked** means the operation was stopped and
**resolved** means it was reviewed and closed. No score is produced, and the
report says when no vulnerability scan has been run.

## SENTINEL (passkeys)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/sentinel` | required | Capability, origin, RP ID and the caller's credentials. |
| POST | `/api/sentinel/register/options` | required | Returns `publicKey` options and a one-time challenge (5 min, single use). |
| POST | `/api/sentinel/register/verify` | required | `{ credential, label? }`. Verifies origin, RP ID, challenge, user-present flag and stores the COSE public key. |
| POST | `/api/sentinel/login/options` | public | `{ email? }`. Always returns options; the allow list is only present when the account exists. |
| POST | `/api/sentinel/login/verify` | public | Verifies the assertion signature and sign counter, then creates a session. |
| DELETE | `/api/sentinel/credentials/:id` | required | Revokes a passkey. The credential can no longer sign in. |

Attestation is requested as `none`, so no attestation statement is validated;
that is stated in the capability response rather than implied.

## VAULT (secrets)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/vault` | required | Secret names and metadata only — never values. Owner also sees system secret names. |
| POST | `/api/vault` | required | `{ name, value, scope?: "user" | "system" }`. System scope is owner-only. |
| POST | `/api/vault/:name/rotate` | required | `{ value?, scope? }`. Re-encrypts with a fresh IV; a new value is optional. |
| DELETE | `/api/vault/:name` | required | `?scope=user|system`. |
| GET | `/api/vault/access` | owner | Recent secret access log. |

A secret name must match `[A-Za-z0-9][A-Za-z0-9._-]{1,79}`. Values are encrypted
with AES-256-GCM under a key held outside the database (`ULTRON_VAULT_KEY` or
`ULTRON_VAULT_KEY_FILE`, mode 0600). The owner and secret name are bound in as
additional authenticated data, so a row moved to another owner or name will not
decrypt.

## Jobs (owner)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/api/jobs` | owner | Worker state, registered handlers, queue counts, 50 most recent jobs. |
| POST | `/api/jobs/tick` | owner | Runs at most one due job. |
| POST | `/api/jobs/run` | owner | `{ type }` from the registered handlers, run immediately. Cannot inject a new job type. |

Queued work is durable: a job is a row with attempts, backoff and a recorded
error, so a restart resumes it and a failure is visible.

## Event contract (task stream)

`GET /api/tasks/:id/events` emits `text/event-stream` frames with `id: <seq>`,
`event: <type>` and a JSON `data` payload. Types include `queued`, `planned`,
`plan_failed`, `step_started`, `step_done`, `step_blocked`, `step_failed`,
`step_rejected`, `approval_needed`, `approval_decided`, `status` and `finished`.
Reconnecting with `Last-Event-ID` or `?after=` resumes without gaps.

---

## Prompt 3 endpoints

All of these require a signed-in session unless noted. Every response is scoped to
the session user; there is no client-supplied user id.

### Agents and ARGON

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/agents` | The 60-agent catalogue with specification, status, health, last run, verification and blockers. |
| GET | `/api/agents/:slug` | One agent's workspace: responsibilities, permissions, tool boundary, input/output contract, execution config and the last 20 runs. |
| POST | `/api/agents/:slug/tasks` | Submit a task to one agent. Returns 409 `AGENT_BLOCKED` with the missing dependency when the agent cannot run. |
| GET | `/api/tasks/:id` | Task state including `executionState`, `dependsOn` per step, attempts, latency, verification and the report. |
| POST | `/api/tasks/:id/cancel` | Cancel a queued or running task. |
| GET | `/api/approvals` | Pending approvals for the signed-in user only. |
| POST | `/api/approvals/:id/decide` | `{"decision":"approve"|"deny"}`. Another account's approval answers 404. |

Execution states: `IDLE`, `UNDERSTANDING`, `PLANNING`, `EXECUTING`, `VERIFYING`,
`COMPLETED`, `AWAITING_APPROVAL`, `BLOCKED`, `FAILED`, `CANCELLED`.

Agent statuses: `REGISTERED`, `CONFIGURED`, `AVAILABLE`, `EXECUTION TESTED`,
`LIVE VERIFIED`, `DEGRADED`, `BLOCKED`, `FAILED`. A catalogue row is never proof of
a live call.

### System status

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/system/status` | Aggregate state derived from checks: `ONLINE`, `DEGRADED`, `OFFLINE`, `INITIALIZING`, `BLOCKED` or `UNKNOWN`, with per-dependency detail and issues. |

`DEGRADED` is returned when the database and vault are ready but no model key is
configured, because chat, agents and tasks cannot produce output.

### News and trading

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/news` | RSS/Atom feed if `ULTRON_NEWS_FEED_URL` is set; otherwise `connected:false` with an explicit breaking-news-unavailable message. |
| GET | `/api/trading` | Quotes from `ULTRON_MARKET_FEED_URL` when set, otherwise from a configured Finnhub key (equities) and CoinGecko crypto (`ULTRON_MARKET_CRYPTO=1`); with no source, no quotes and `tradingImplemented:false`. |
| POST | `/api/trading/watchlist` | `{"symbol":"AAPL","label":"optional"}`. A note, not a price. |
| DELETE | `/api/trading/watchlist/:id` | Remove a watchlist entry owned by the session user. |

### Personal workspaces

| Method | Path | Purpose |
| --- | --- | --- |
| GET/POST | `/api/wellbeing` | List or add private wellbeing entries (`kind`, `title`, `detail`, `metric`, `unit`, `occurredAt`). |
| DELETE | `/api/wellbeing/:id` | Delete an owned entry. |
| GET/POST | `/api/finance` | Manual income/expense/budget/goal records in cents, with an `origin` of `manual`. |
| DELETE | `/api/finance/:id` | Delete an owned record. |
| GET/POST | `/api/shopping` | Research list with a manual price, source and status. |
| PATCH | `/api/shopping/:id` | Change status (`wanted`, `saved`, `bought`) or note. Marking bought records a note; it does not place an order. |
| DELETE | `/api/shopping/:id` | Delete an owned item. |
| GET/POST | `/api/devices` | ORBIT registry. Registered devices are never reported as connected or verified. |
| DELETE | `/api/devices/:id` | Remove an owned device record. |

---

# Prompt 4 endpoints

### Integrations

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/integrations` | Catalogue for this account: each item carries `auth` (method, scopes, docs, verification, OAuth configured?) and `connection` (null until something was stored). `status` describes this account, not the catalogue. |
| GET | `/api/integrations/:slug` | Full provider specification, requirements and this account's connection. |
| POST | `/api/integrations/:slug/connect` | OAuth: returns `{ authorizeUrl }` built with state, scopes, redirect and PKCE where required. `501 OAUTH_NOT_CONFIGURED` names the missing variables. API-key providers answer `400 NEEDS_CREDENTIAL`. |
| GET | `/api/integrations/oauth/callback` | Provider redirect target. Validates single-use state, exchanges the code, stores tokens in VAULT, verifies the account, then `303` back to `/?integration=<slug>&status=connected|configured`. Failures redirect with `integration_error=<code>`. |
| POST | `/api/integrations/:slug/credentials` | `{ "apiKey": "..." }`. Format check, one read-only verification call where available, then VAULT storage. Never returns the value. Status is `connected` only if the provider accepted it, otherwise `configured`. |
| POST | `/api/integrations/:slug/revalidate` | Re-runs the read-only verification for a stored API key. |
| POST | `/api/integrations/:slug/disconnect` | Deletes the VAULT secret and the connection row. |

### News

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/news/video` | Video items only when `ULTRON_NEWS_VIDEO_FEED_URL` supplies media enclosures. Each item is labelled `recording: true`, `liveClaim: false`. Includes `liveFeeds` limited to configured feeds. |
| GET | `/api/news/headlines` | Headline, source, publication time, freshness and original link. Nothing is generated or reworded. |

### Trading

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/trading` | Quotes with `history`, `portfolio` when the provider supplies it, `bot` runtime state, `environment`, `orderRoute: null`. |
| GET | `/api/trading/bot` | Configuration and runtime state separately. `running` is only true when a configured endpoint says so. No order permission. |
| POST | `/api/trading/session` | `{ "acknowledge": true }` required (`400 ACKNOWLEDGEMENT_REQUIRED`). Records a view-only acknowledgement. No order is placed. |

There is no order route. `POST /api/trading/orders` is a `404`.

### Finance

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/finance` | Entries, summary, `cards`, `cardProvider`, `cardSummary`, `savings`, `savingsSummary`. |
| POST | `/api/finance/cards/link` | Starts a provider-hosted linking session: `{ url, sessionId }`, or `501 CARD_PROVIDER_UNAVAILABLE`. |
| POST | `/api/finance/cards/complete` | `{ "sessionId": "..." }`. Reads the provider's masked facts and stores brand, last four, expiry, currency and a verified balance if supplied. No PAN/CVV/PIN field exists. |
| DELETE | `/api/finance/cards/:id` | Remove an owned masked card record. |
| POST | `/api/finance/savings` | `{ label, target, saved, currency }`. Manual plan, `origin: "manual"`. |
| PATCH | `/api/finance/savings/:id` | Update a manual goal. A connected balance cannot be edited by hand (`409 CONNECTED_BALANCE`). |
| DELETE | `/api/finance/savings/:id` | Delete an owned goal. |

### Speech

Speech has no server route of its own. The browser transcribes with the Web Speech API and
sends the text to `POST /api/chat`, so speech and typed chat share one conversation, memory
context and provider path. The page is served from the shell at `#/speech`; the top-bar
microphone button opens it.