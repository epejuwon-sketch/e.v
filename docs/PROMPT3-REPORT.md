# ULTRON OS — Prompt 3 report

ARGON orchestration, 60 agents, individual workspaces, eight destinations, the
globe, system status, honest news and responsive layout.

Date: 2026-12-02
Verdict: **implemented and verified with isolated tests; live model execution is
BLOCKED because no `GEMINI_API_KEY` exists in this environment.** The app reports
that state instead of pretending otherwise.

---

## 1. ARGON architecture and implementation

ARGON is the orchestration layer in `argon.mjs`. It does not talk to a model on its
own beyond planning calls: NEON owns the provider, ARGON owns coordination.

- **Interpret** an approved request into a plan (`UNDERSTANDING` → `PLANNING`).
  With a model, ARGON asks for a JSON plan; without one it uses a deterministic
  fallback playbook that can plan but cannot execute.
- **Graph validation** (`validateGraph`): every step gets an agent slug, kind,
  effect; dependencies are numbers of earlier steps only, deduplicated and sorted,
  so a forward edge or cycle cannot exist.
- **Scheduling**: steps whose dependencies are done run in waves; independent
  steps run in parallel up to `ULTRON_ARGON_CONCURRENCY` (default 2, max 4).
- **Retries/timeouts**: up to 3 attempts per step for retryable provider failures
  (`RATE_LIMITED`, `MODEL_UNREACHABLE`, `MODEL_TIMEOUT`); per-step timeout is
  `ULTRON_ARGON_STEP_TIMEOUT_MS` (default 90s).
- **Approval gates**: any step with effect `publish`, `spend`, `delete` or `send`
  stops at AEGIS's approval gate and the task enters `AWAITING_APPROVAL`.
- **Cancellation**: `cancelTask` records `cancelled_at`, marks `CANCELLED`, and the
  runner stops before the next step.
- **Verification** (`verifyTask`): every step must have output and a passed
  verification; completion is only written when verification passes. The report
  (`report_json`) lists per-step status, attempts, latency and verification.
- **Events**: every transition is emitted and persisted with a sequence number, so
  the UI can replay without gaps.

Separation is enforced in code: ARGON calls `neon.complete` through agent-scoped
execution, checks AEGIS's `needsApproval` before consequential steps, and records
security events. NEON has no scheduling state; AEGIS has no plan state.

## 2. DAG execution and verification report

Evidence: `node verify.mjs` — check *"ARGON builds a dependency-aware DAG and
verifies before completing"*.

- A 4-step engineering plan is built; at least one step declares a dependency.
- Two steps share step 2 as their only dependency (parallel branches).
- Final state is `COMPLETED` **and** `verification.passed === true`.
- The execution report contains every step; all steps are `done`.

Additional checks: retry after a transient 503 completes; a timed-out step fails
the task with the provider timeout recorded on the step and
`verification.passed === false`; cancellation ends `CANCELLED` with `cancelledAt`;
a publish step waits at `AWAITING_APPROVAL` and completes only after an approval.

## 3. Complete 60-agent catalogue

`docs/AGENT-REGISTER.md` (generated from `agentspec.mjs`): AGT-01 … AGT-60, unique
IDs, name, role, division, purpose, responsibilities, capabilities, tool allowlist,
permissions, input/output schema, execution config, status, health, last execution,
verification and blockers.

The catalogue extends the existing `registry.mjs` roster (60 definitions already
present from Prompt 1); no duplicate agent system was introduced.

## 4. Per-agent implementation and verification status

| Claim | Evidence |
| --- | --- |
| 60 specifications exist | `/api/agents` returns 60; verify check asserts unique `AGT-01…AGT-60` and required fields |
| Tools are least-privilege | every agent's tools ⊆ `neon.complete`, `memory.read.own`; test asserts this |
| Status is evidence-based | with no key all 60 are `BLOCKED`; no `liveVerified` claim; no invented run history |
| Execution tested | only against the local Gemini-contract stub (`EXECUTION TESTED`), never Google |
| Live verified | **0 of 60** — no API key |

Every one of the 60 shares the same implementation path: a scoped prompt, one
`neon.complete` call, output length/shape validation and an `agent_runs` record.
They differ in purpose and instruction, not in privilege.

## 5. Individual workspace implementation

`/api/agents/:slug` + the `agent` view:

- identity, description, purpose, role, division, mode, status, health, detail;
- responsibilities and capabilities;
- permissions and an explicit allowed/denied tool boundary;
- execution configuration and the input/output contract;
- task input and execution controls (disabled with the exact blocker when
  unavailable);
- the last 20 runs with status, attempts, latency, verification and a task link;
- errors and blockers shown as they are, never hidden.

Routing: `#/agent/<slug>`; unknown slugs return 404 and the UI falls back to the
catalogue.

## 6. Agent permissions and tool boundaries

- Explicit allowlist per agent (`neon.complete`, `memory.read.own`).
- Server-side permission check (`task.create`) before any submission.
- Availability check before a run; blocked agents answer `409 AGENT_BLOCKED`.
- Owner scoping on every query (`user_id`), including approvals (a foreign
  approval answers 404).
- Timeouts, retries, cancellation and per-step error isolation.
- Audit events for agent task submission and every approval decision.
- No agent inherits another's access: there is no shared tool registry to inherit.

## 7. Navigation and route inventory

Added: **Command, Agents, News, Trading, Wellbeing, Finance, Shopping, Devices.**
Preserved: Terminal, E.V., Tasks, Connections, Memory, Status, Audit. All 15 are in
the same rail with the same components; the eight new views reuse `panel`,
`grid-2/3`, `chips`, `table`, `stat`, `alert` and `btn` patterns.

Hash routes: `#/command` (default), `#/agents`, `#/agent/<slug>`, `#/news`,
`#/trading`, `#/wellbeing`, `#/finance`, `#/shopping`, `#/devices`, plus the
preserved routes. Verify asserts every destination and every old route is present
and that Command is the default.

## 8. Command interface

The Command view combines a decorative globe, a command form, the live system
state, approvals, recent tasks and the last conversation turns. A submission
creates an ARGON task and opens it in Tasks; nothing is answered locally.

## 9. News and breaking-news source status

- `news.mjs` fetches RSS/Atom only when `ULTRON_NEWS_FEED_URL` is configured;
  parses titles, links, sources and publication dates; marks publisher-provided
  breaking items; expires to `stale` after the freshness window.
- **No feed is configured here.** `/api/news` returns `connected:false`, zero
  headlines, zero breaking items, and:
  `BREAKING NEWS UNAVAILABLE — No verified live news source is currently connected.`
- Verify asserts the empty state, the explicit message and the named missing
  configuration. Nothing is generated to fill the panel.

## 10. Trading data-source status

- `market.mjs` reads a licensed JSON quote feed only when
  `ULTRON_MARKET_FEED_URL` is configured, preserving delayed flags, `asOf` and
  source per quote.
- **No provider is configured.** `/api/trading` returns `connected:false`, no
  quotes, `tradingImplemented:false`, and says no price, balance or order is
  fabricated.
- Watchlists are stored user records only. No order endpoint exists.

## 11. Wellbeing implementation

Private `wellbeing_entries` (migration 008): kind, title, detail, optional metric
and unit, occurred time. Add/list/delete, owner-scoped. Summary covers the last
seven days by kind. The UI states that no health service is connected, nothing is
imported and this is not medical advice.

## 12. Finance data-source status

Manual `finance_entries` in integer cents with currency, category and
`origin = 'manual'`. Add/list/delete, per-kind per-currency totals, and a visible
"connected entries" count that is 0. No bank connection exists; the UI says every
figure is entered by hand.

## 13. Shopping data-source status

`shopping_items` hold name, quantity, note, a price the user typed, currency and
source (`manual entry`). Statuses `wanted`/`saved`/`bought` are user notes. No
shop, price feed or checkout exists; marking bought explicitly does not claim an
order or payment.

## 14. Devices and ORBIT implementation

`devices` registry with name, kind, identifier, notes and `connection_state`.
Register/list/remove, owner-scoped. ORBIT reports `not_connected`, `connected: 0`,
`verified: 0`. A device is never shown as connected or verified; there is no
connector that could prove it.

## 15. Animated globe implementation

`public/globe-core.js` is pure geometry (sphere points, Y rotation, tilt
projection, latitude/longitude lines and surface markers). The Command view draws
it on a canvas at ≤30fps with a device-pixel-ratio cap, a reduced-size model below
520px, and a static single frame under `prefers-reduced-motion`. If canvas is
unavailable, a CSS orb fallback is shown. `overlays` is always empty and the note
reads *"Geometry only. No live connections, aircraft, satellites, events or
locations are drawn."* Verify asserts rotation behaviour, geometry presence,
marker counts, an empty overlay list and the honesty note.

## 16. System-status indicator

A topbar pill shows `ONLINE` / `DEGRADED` / `OFFLINE` / `BLOCKED` / `INITIALIZING` /
`UNKNOWN`, derived server-side in `health.systemStatus` from process, database,
migrations, vault, model, ARGON capacity and agent availability. Clicking it opens
Status, which lists every check, the issues and the note explaining the meaning.

Current real state: **DEGRADED** — process/database/migrations/vault ready, no
model key. Verify asserts `DEGRADED` without a key and `ONLINE` with the stub
provider configured.

## 17. Mobile responsiveness test results

Implemented with the existing visual identity:

- rail becomes an off-canvas drawer at 820px; nav scrolls independently with the
  footer pinned;
- `command-grid` collapses to one column at 1020px;
- globe height steps 280 → 260 → 220 → 190px;
- agent grid: 240px minimum columns at 820px, one column at 520px;
- tables scroll horizontally inside their panels; touch targets get a 34px minimum;
- the status pill stays visible while the model/clock pills collapse on phones;
- forms wrap and textareas resize.

**Not tested on a physical phone or in a browser viewport.** The checks above are
CSS inspection plus the automated page/asset assertions; no responsive screenshot
was taken. Treat device rendering as unverified until looked at.

## 18. Security and regression test results

`node verify.mjs` → **84 of 84 checks passed, exit 0.**

- 67 Prompt 1/2 checks still pass (auth, sessions, passkeys, vault, AEGIS, memory,
  conversations, jobs, provider errors/timeouts, pages, audit).
- New checks cover catalogue completeness, tool boundaries, blocked submissions,
  DAG/dependency/parallel branches, verification, retry, timeout, cancellation,
  approval gate, run recording, workspace CRUD, cross-account read/delete denial,
  approval isolation, system status, news/trading no-fabrication, globe honesty and
  navigation preservation.

Fix found during testing: approvals were listed globally; they are now filtered by
task owner, and deciding another account's approval returns 404.

## 19. Files changed and migrations added

New: `agentspec.mjs`, `workspaces.mjs`, `news.mjs`, `market.mjs`,
`public/globe-core.js`, `docs/AGENT-REGISTER.md`, this report.

Changed: `argon.mjs` (DAG engine), `health.mjs` (`systemStatus`), `server.mjs`
(routes), `migrations.mjs` (007, 008), `public/index.html` (navigation, status
pill), `public/app.js` (eight views, agent workspace, globe, forms),
`public/styles.css` (globe, badges, responsive rules), `verify.mjs` (+17 checks),
`docs/API.md`.

Migrations: `007_argon_dag_and_agent_runs`, `008_workspaces`. The real database is
now at schema 008 with the existing owner preserved (2 migrations applied on
restart).

## 20. Remaining blockers and external dependencies

| Blocker | Consequence | What would clear it |
| --- | --- | --- |
| No `GEMINI_API_KEY` | all agents `BLOCKED`, system `DEGRADED`, chat `NOT_CONFIGURED` | set the key or a VAULT system secret |
| No news feed | News and breaking news show the explicit unavailable state | `ULTRON_NEWS_FEED_URL` to a trusted RSS/Atom feed |
| No market provider | no quotes or charts; watchlist only | licensed `ULTRON_MARKET_FEED_URL` |
| No ORBIT connector | devices are registry records only | a device connector with proof of connection |
| No real-device passkey ceremony | passkey verification tested only with a software authenticator | a secure origin, authenticator and human |
| No browser/device visual pass | responsive layout and globe are code-verified, not seen | open the app in a browser at phone widths |

Prompt 3 stops here. Prompt 4 has not been started.
