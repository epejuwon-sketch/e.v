# ULTRON OS

A personal AI operating system. It plans work, runs it through 60 registered
specialist agents, keeps memory, and stops to ask you before anything outside
the system happens.

Zero dependencies. No build step. Node's own HTTP server and Node's own SQLite.

## What is actually working

| Part | State |
| --- | --- |
| Accounts, sessions, owner/invite gating | working |
| Chat with E.V. | working, needs a model key |
| Task planning + step execution | working, needs a model key |
| Approval gate before publish / spend / delete / send | working |
| Live task events (server-sent events) | working |
| Memory store | working, on this server only |
| 60-agent registry | catalogue only — registered, never a background process |
| 40 integrations | catalogue only — no OAuth connectors in this build |
| Versioned migrations, health/readiness endpoints | working, verified |
| Sessions: list, revoke, revoke-all, password change | working, verified |
| AEGIS security events, scoped review, incident resolution | working, verified |
| VAULT secret encryption at rest, rotation, access log | working, verified |
| SENTINEL passkey server (challenges, signatures, counters) | working, verified with a software authenticator; no real-device ceremony yet |
| NEON conversation continuity and call metadata | working, verified against a local provider stub; a live Gemini call needs a key |
| Memory scopes, provenance, retention job | working, verified |
| Durable background job queue | working, verified |
| Google Drive memory replication | **not built** — the catalogue entry says so |

Two honest limits, stated here and in the interface:

1. **Nothing is "live" without a real connection.** A listed integration is
   *registered*. Only an integration with a verified connection reports *live*.
2. **A registered agent is not a running program.** An agent is a role the
   reasoning model is asked to play, and the output is labelled *simulated*.

## Requirements

- Node.js **22.5 or newer** (`node:sqlite` is built in from that version).
- A Google Gemini API key, if you want thinking, chat or task output.

Check your Node version:

```bash
node --version
```

## Run it

```bash
GEMINI_API_KEY="your-key-here" node server.mjs
```

Then open <http://localhost:8787>.

You can also start it without a key and paste the key into **Status → Reasoning model**
after signing in as the owner. It is stored encrypted in VAULT as the system secret
`GEMINI_API_KEY`, never returned to a browser, and takes effect on the next request.

Without a key the server still starts. The interface works, chat returns a clear
`NOT_CONFIGURED` message, and tasks plan but every step is marked **blocked**
instead of inventing an answer.

### Environment variables

| Name | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `ULTRON_DB` | `./ultron.db` | SQLite file |
| `GEMINI_API_KEY` | — | Model key. Read on the server, never sent to the browser |
| `ULTRON_MODEL` | `gemini-3.5-flash-lite` | Model name. Google no longer issues `gemini-2.5-flash` to new keys. A failure is reported, never swapped for another model |
| `ULTRON_INVITE_CODE` | — | Needed for every account after the first |
| `ULTRON_LOG` | — | Set to `off` to silence per-request logs; `ULTRON_LOG_LEVEL` sets `debug\|info\|warn\|error` |
| `ULTRON_VAULT_KEY` | — | 32-byte base64 vault key (hosted deployments). Otherwise a key file is created |
| `ULTRON_VAULT_KEY_FILE` | `./.ultron/vault.key` | Vault key file, created mode 0600. Never stored in the database |
| `FINNHUB_API_KEY` | — | Finnhub key for live equity quotes on the Trading watchlist (price, day range, previous close). Prefer storing it on Status, which writes it to VAULT as the system secret `FINNHUB_API_KEY` |
| `ULTRON_MARKET_CRYPTO` | — | Set to `1` for live BTC/ETH/SOL quotes and 24h history from CoinGecko's public API. Combines with Finnhub when both are configured |
| `NEWSAPI_KEY` | — | NewsAPI.org key for live headlines (publisher, time, link, image). Prefer storing it on Status, which writes it to VAULT as the system secret `NEWSAPI_KEY`. Free tier is 100 requests/day, development only |
| `ULTRON_NEWSAPI_URL` | `https://newsapi.org` | NewsAPI base. The verifier points it at a local stub; a deployment rarely needs to set it |
| `ULTRON_FINNHUB_URL` | `https://finnhub.io/api/v1` | Finnhub API base. The verifier points it at a local stub; a deployment rarely needs to set it |
| `ALPHAVANTAGE_API_KEY` | — | Alpha Vantage key for daily history (and quotes when Finnhub is absent). Prefer storing it on Status, which writes it to VAULT as the system secret `ALPHAVANTAGE_API_KEY`. Free tier is 25 calls a day and 5 a minute |
| `ULTRON_ALPHAVANTAGE_URL` | `https://www.alphavantage.co/query` | Alpha Vantage API base. The verifier points it at a local stub; a deployment rarely needs to set it |
| `ULTRON_MODEL_RETRIES` | `2` | Retries for transient Gemini failures (429/5xx) |
| `ULTRON_MODEL_TIMEOUT_MS` | `90000` | Per-request model timeout |
| `ULTRON_GEMINI_ENDPOINT` | Google's endpoint | Pin a regional endpoint, or point tests at a local stub |
| `ULTRON_RP_ID` | request host | Relying party ID for passkeys. Set it to the served domain in a real deployment |
| `ULTRON_SECURITY_ALERT_LEVEL` | `high` | Minimum severity that is worth an alert |
| `ULTRON_SECURITY_ALERT_WEBHOOK` | — | When set, alerts at or above that severity are POSTed here |

### First account

The first account created becomes the **owner**. Every later account needs
`ULTRON_INVITE_CODE`. If that variable is unset once an owner exists,
registration is closed.

## Files

| File | Job |
| --- | --- |
| `server.mjs` | HTTP server, routing, auth, sessions, static files, SSE |
| `db.mjs` | Opens SQLite, applies migrations, query helpers |
| `migrations.mjs` | Versioned, reversible schema migrations and their ledger |
| `registry.mjs` | The 60 agents and 40 integrations, seeded into the database |
| `neon.mjs` | Intelligence: the only place that talks to a model |
| `argon.mjs` | Orchestration: task planning, step execution, approvals, event log |
| `aegis.mjs` | Security control plane: permissions, events, redaction, rate limiting |
| `sentinel.mjs` | Passkey registration and assertion verification, device sessions |
| `vault.mjs` | AES-256-GCM secret storage, rotation, access audit |
| `memory.mjs` | Scoped memory with provenance, retention and secret refusal |
| `conversations.mjs` | Per-user conversation continuity and bounded context |
| `jobs.mjs` | Durable background job queue and worker |
| `health.mjs` | Liveness, readiness and service snapshots |
| `logging.mjs` | Structured JSON logs with request correlation and redaction |
| `pages.mjs` | The 112-page registry, reconciled against what is actually built |
| `verify.mjs` | End-to-end checks that start their own servers and throwaway databases |
| `docs/API.md` | The API contract: paths, schemas, auth, permissions, errors |
| `public/index.html` | The interface shell |
| `public/styles.css` | Styling |
| `public/app.js` | All client logic, no framework |

## The four statuses

Agents and integrations both use exactly four:

- **registered** — known to the system, has never produced anything.
- **simulated** — output produced by the reasoning model, labelled as such.
- **live** — a real external connection is verified.
- **unavailable** — declared in the catalogue but cannot run here.

Tasks use four as well: **queued**, **running**, **needs_you**, **finished**.
A finished task carries an outcome: `done`, `partial`, `blocked`, `failed`,
`cancelled` or `interrupted`.

## How a task runs

1. You describe what you want. ARGON asks the model for a plan: 2–5 steps, each
   assigned to a registered agent, each with an effect (`read`, `write`,
   `publish`, `spend`, `delete`, `send`).
2. Steps with a real external effect stop at an **approval gate**. The task
   moves to `needs_you` and nothing happens until you approve or deny.
3. Each step runs in order. Every state change is written to the event log, so
   the interface can replay exactly what happened — including after a restart.
4. A restart cannot resume a run in progress. Those tasks are marked
   `interrupted` with a plain explanation rather than spinning forever.

## API

All routes are same-origin. Mutations require a session cookie.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/register` | Create an account |
| POST | `/api/auth/login` | Sign in |
| POST | `/api/auth/logout` | End the session |
| GET | `/api/me` | Current user |
| GET | `/api/agents` | 60 registered agents |
| GET | `/api/integrations` | 40 catalogued integrations |
| POST | `/api/integrations/:slug/connect` | Returns `501` with an honest reason |
| GET/POST | `/api/chat`, `/api/chat/messages` | Conversation |
| GET/POST | `/api/memories` | Memory |
| DELETE | `/api/memories/:id` | Forget one memory |
| GET/POST | `/api/tasks` | List / create tasks |
| GET | `/api/tasks/:id` | One task with steps |
| GET | `/api/tasks/:id/events` | SSE stream, replayable |
| POST | `/api/tasks/:id/cancel` | Stop a task |
| POST | `/api/approvals/:id/decide` | `approve` or `deny` |
| GET | `/api/status` | System truth, including service states and the page summary |
| GET | `/api/pages` | The 112 approved page slots and the 8 working screens |
| GET | `/api/audit` | Audit trail, owner sees all, a member sees only their own |
| GET | `/api/health`, `/api/health/ready` | Liveness and readiness |
| GET | `/api/health/detail` | Full service and migration snapshot (signed in) |
| GET | `/api/neon` | Provider, model, retry policy, recent calls |
| POST | `/api/neon/health/check` | Real provider check when a key exists |
| GET/POST/PATCH/DELETE | `/api/conversations…` | Conversation continuity, isolated per user |
| GET/PATCH/DELETE | `/api/memories…` | Scoped memory, provenance, retention |
| GET/POST | `/api/auth/sessions`, `/api/auth/password` | Session review, revocation, password change |
| GET | `/api/security`, `/api/security/events` | AEGIS events, scoped by role |
| GET/POST/DELETE | `/api/vault…` | Secret metadata, storage, rotation, deletion |
| GET/POST/DELETE | `/api/sentinel…` | Passkey capability, registration, sign-in, revocation |
| GET/POST | `/api/jobs`, `/api/jobs/run` | Background queue (owner) |

Full request and response schemas, permissions and error codes are in
[`docs/API.md`](docs/API.md).

## Verify it

```bash
node verify.mjs
```

The script starts two servers on random ports against temporary databases, plus a
local stub that speaks the Gemini `generateContent` contract. It runs 67
behavioural checks — authentication, session revocation, password change, role
and permission boundaries, cross-origin rejection, migrations, transaction
rollback, foreign keys, VAULT encryption and round-trip decryption, AEGIS event
scoping, passkey registration and assertion with a software authenticator,
conversation isolation and continuity, provider retry / malformed reply / error /
timeout with no silent fallback, memory scopes and retention — then deletes the
databases.

The stub is **not Google**. These checks prove the provider contract; they do not
prove a live Gemini call. That needs a real key. Exit code 0 means every check
passed.

## Security notes

- Passwords are hashed with scrypt and a per-user salt, and capped at 200
  characters so a huge input cannot be used to burn CPU.
- Sessions are random 32-byte tokens in an `HttpOnly`, `SameSite=Lax` cookie.
- The model key is read from the environment on the server only.
- Login and registration are rate limited per IP; chat is limited per user.
- Cross-origin state changes are rejected.
- Every sensitive action is written to the audit log. The owner sees the whole
  trail; a member sees only the entries they caused or that name them.
- Secrets that look like keys are redacted before being stored in step output.
- Every response carries a content security policy (`script-src 'self'`), nosniff,
  `Referrer-Policy: no-referrer` and a restrictive `Permissions-Policy`.
- A malformed cookie or percent-encoded URL is handled, not allowed to throw.

## Known limits

- `node:sqlite` prints an experimental-feature warning on Node 22.
- Memory is stored in one SQLite file on one machine. There is no Drive sync.
- No integration connector exists yet, so no connection can honestly be `live`
  except the reasoning model itself.
- The server has no email verification or password reset (no mail provider).
- The 112-page architecture is registered, but only page 112 (Master Terminal)
  has a confirmed identity. Pages 01–111 are recorded as unassigned slots, not
  invented pages, while the other seven working screens have no approved page
  number yet.
- Google Drive, ORBIT, ATLAS, FORGE, PULSE and CARAVAN are not implemented. They
  are named responsibilities, not running subsystems. SENTINEL and VAULT are
  implemented server-side; see their status rows above and the Prompt 2 report.
- A real passkey ceremony has not been completed: it needs an authenticator, a
  browser on a secure origin and a person. Run it there before calling passkeys
  verified on hardware.
- Live Gemini verification is blocked until a key exists. Nothing here claims a
  Google call has succeeded.
- No vulnerability scan has been run. AEGIS reports what the running system
  observed, never a security score.
- AEGIS incident creation happens through the security layer; there is no generic
  "open incident" endpoint, so only resolution is exposed over HTTP.
- Integration connectors, Drive replication and agent-side tool execution remain
  unbuilt, so those capabilities stay in the catalogue.
- The interface polls the task list every 20 seconds for the approval badge;
  an open task additionally uses server-sent events.

## License

MIT
