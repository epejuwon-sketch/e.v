# ULTRON OS — PROMPT 5 OF 5

**Final pass: release hardening, honest handover, and close-out.**

This is the last prompt of the programme. Do not begin Prompt 6 — there is none.

---

You are continuing a working system, not starting one. Prompts 1–4 are implemented,
verified and documented. Your job in this final prompt is to make the system safe to hand
over and honest about what it can and cannot do — not to add features.

## A. State you are inheriting

Confirm this from the running system before you change anything; if reality differs, say so
and work from reality.

- **Schema 009**, nine versioned migrations, `node:sqlite`, WAL journal, zero npm dependencies,
  no build step. Node 22.5+ only.
- **`node verify.mjs` → 113 of 113 checks passed**, exit 0. It boots six isolated servers
  (main, a NEON-with-Gemini-contract server, and a feature app with local OAuth / news /
  market / card / bot stubs) against throwaway databases.
- Modules: `server.mjs`, `db.mjs`, `migrations.mjs`, `neon.mjs`, `conversations.mjs`,
  `registry.mjs` + `agentspec.mjs`, `argon.mjs`, `aegis.mjs`, `sentinel.mjs`, `vault.mjs`,
  `memory.mjs`, `jobs.mjs`, `workspaces.mjs`, `integrations.mjs`, `cards.mjs`, `news.mjs`,
  `market.mjs`, `health.mjs`, `logging.mjs`, `pages.mjs`.
- Shell: `public/index.html`, `public/app.js`, `public/styles.css`, `public/earth.js`,
  `public/globe-core.js`, `public/earth-data.js`, `public/earth-texture.png`.
- Existing docs: `README.md`, `docs/API.md`, `docs/AGENT-REGISTER.md`,
  `docs/PROMPT2-REPORT.md`, `docs/PROMPT3-REPORT.md`, `docs/PROMPT4-REPORT.md`.
- Current honest state: no model key, no OAuth client credentials, no news/video feed, no
  market feed, no card provider, no bot endpoint, no real-device passkey ceremony. Every one
  of those must keep reporting *blocked / configured / unavailable*, never *connected*.

## B. Non-negotiables

1. **Preserve the product.** Keep the interface, navigation, design language, routes and
   components. This prompt adds no screens and removes none. Where a fix requires UI, the
   change must be smaller than the page it sits in.
2. **Zero dependencies, no build step, no bundler, no framework, no CDN.** Node built-ins and
   first-party files only. Do not add `package.json` dependencies.
3. **No fabricated state.** No invented connection, price, balance, trade, headline, message,
   timestamp, metric, screenshot, log line or test result. A check you did not run is
   reported as not run.
4. **No weakened verification.** Existing checks may be rewritten only to test the new
   correct behaviour more strictly; never deleted, skipped, loosened or silenced. Exit status
   must stay meaningful (`pipefail` if you pipe).
5. **No destructive or external actions without explicit instruction.** No `git push`, deploy,
   publish, DNS change, or deletion of the live database. Backups are copies, not moves.
6. **Secrets never leave the server.** Not into docs, logs, HTML, exports, error messages,
   screenshots, or this conversation.

---

## C. Deliverables

### 1. Release audit and one source of truth

- Walk every route and every screen as the owner and as a second ordinary account. Record the
  result in `docs/STATE.md`.
- `docs/STATE.md` is a capability matrix with one row per capability and one column per
  evidence level: **implemented**, **tested (throwaway DB)**, **contract-tested (local stub)**,
  **live verified**, **blocked** (with the exact variable name), plus the file and route that
  proves it. Nothing may be marked *live verified* without a call to a real external service
  in that same session; if there is none, the row says so.
- Mark stale documentation. `README.md` currently claims 40 integrations are
  "catalogue only" and omits Prompt 4 — that is now false. Fix the claim, not the history.

**Accept:** `STATE.md` exists, every capability in the system appears exactly once, every
*live verified* row names the service and the time it was called, and every *blocked* row
names a variable that the server actually reads.

### 2. Schema 010 — data lifecycle

Migration `010` plus code:

- **Export.** `GET /api/export` returns one JSON document for the signed-in account:
  profile, conversations and messages, memory entries with scopes, tasks and steps, jobs,
  approvals, wellbeing, finance records, savings goals, masked cards, watchlist, devices,
  integration *metadata* (slug, method, status, timestamps — never tokens or keys), and
  audit events that concern that account. Secrets are excluded by construction, not filtered
  by string matching.
- **Account deletion.** An owner-only, password-confirmed route that deletes that account's
  rows in a defined order, revokes sessions, removes its vault entries, and leaves an audit
  record of the deletion itself with no personal content. It must not be able to delete the
  last owner or the system's own audit chain.
- **Retention.** A documented retention policy per table with the job that enforces it
  (memory retention already exists — extend, don't duplicate). Dry-run mode reports what
  would be deleted before anything is.
- **Backup and restore.** A first-party maintenance command (Node script, no new
  dependency) that produces a consistent copy of the database using SQLite's own backup
  facility, plus an integrity check and a checksum; and a restore path that refuses to
  overwrite a running database. Include a documented restore drill.

**Accept:** export → delete account → log in as another account shows none of the deleted
data; restoring a backup into a fresh file reproduces the same row counts and passes
`PRAGMA integrity_check`; retention dry-run changes nothing and names exactly what a real run
would remove; export contains no value that also appears in the vault.

### 3. Security hardening (verify each, don't assume)

- Enumerate every mutating route and prove each one: requires a session, rejects a foreign
  `Origin`/`Sec-Fetch-Site`, rejects a missing CSRF token where the design uses one, and
  scopes every query by the session user's id (never a client-supplied owner id). Route
  inventory belongs in `docs/SECURITY.md` as a table, generated by a script so it cannot drift.
- Cookies: `HttpOnly`, `SameSite`, `Secure` when the request is HTTPS, and a session that is
  rotated on login and on privilege change. Prove session fixation is impossible.
- Add bounded rate limiting to login, invite acceptance, password change, API-key connect,
  OAuth start/callback and export. State the limits in `docs/SECURITY.md`; they must be
  per-account *and* per-address, in-memory is acceptable only if documented as such.
- Logs: prove no secret, token, key, password, PAN-like sequence or session id reaches any log
  sink or error body. Add a redaction test with canary values.
- Headers: review the whole CSP against what the app actually loads, remove anything no
  longer needed, and keep `microphone=(self)` with camera, geolocation and payment disabled.
  Document every origin allowed by `img-src`, `media-src` and `frame-src` and why.
- Serve-behind-TLS notes: what the operator must set at the reverse proxy, and how the app
  decides a request is HTTPS. Do not implement TLS termination in Node.
- Add a `docs/SECURITY.md` section on threat model: what an attacker with the session cookie
  gets, what an attacker with the database file gets (vault is encrypted — say with what, and
  what that does and does not protect), and what a malicious integration response can do.

**Accept:** a route-by-route authz/CSRF test set passes, including the negative cases (other
account's ids answer 404, not 403 with data); a canary secret test finds zero leaks; the route
inventory script's output matches the server's actual registrations.

### 4. Reliability and operations

- Graceful shutdown: stop accepting connections, finish in-flight requests within a bound,
  checkpoint WAL, exit 0; a second signal exits immediately. Prove with a live probe.
- Startup recovery: a job that was running when the process died is not left `RUNNING`
  forever — mark it interrupted with a reason, and do not silently re-run side-effecting work.
- Bounded timeouts on every outbound call (model, feeds, OAuth, card provider, bot). A hung
  provider must degrade the page, not the process.
- One error taxonomy used by every route (`code`, `message`, HTTP status), documented in
  `docs/API.md`, and no stack traces or SQL text in responses.
- `process.on('unhandledRejection')` / `uncaughtException` behaviour: log, mark degraded, do
  not pretend health. Prove readiness reflects it.
- Health/readiness must distinguish *process alive*, *database ready*, *vault ready*, *schema
  current* and *model configured*, and must never return `ONLINE` while a hard dependency is
  unusable.

**Accept:** kill -TERM mid-request completes or cleanly aborts with exit 0 and a checkpointed
WAL; a simulated hung provider leaves the server responsive; a forced rejection flips
readiness to degraded and is visible on the status screen.

### 5. Accessibility and mobile close-out

- Keyboard-only path through sign-in, nav, chat, approvals, connections, speech (start/stop),
  and finance forms; visible focus at every stop; focus trapped in modals and returned on
  close; Escape closes; no keyboard trap.
- ARIA: icon-only controls named, live regions for task events and speech states, table
  headers on all data tables, form errors linked to their fields.
- Contrast: check the palette actually used in dark mode, including muted text on panels and
  the degraded/unavailable pills; fix the real failures and record the measured ratios in
  `docs/ACCESSIBILITY.md`.
- Reduced motion: Earth, orb, and any transition must stop or simplify; verify with the media
  query forced.
- Widths: 320, 390, 768, 1024, 1440 — no horizontal page scroll, no clipped controls, tap
  targets at least 40 px on touch.

**Accept:** the checks above are recorded in `docs/ACCESSIBILITY.md` with what was measured
and what was not; anything unmeasured is labelled unmeasured.

### 6. Performance, measured

- Measure and record in `docs/PERFORMANCE.md`: cold start to ready, first useful paint,
  transferred bytes and request count for the shell, `public/app.js` parse+execute time, Earth
  frame time at 390 px and 1440 px, and the five slowest SQL statements with their timings.
- Fix only what the measurements show is bad; do not optimise on suspicion. Any claimed
  improvement must show before/after numbers from the same machine and command.
- Publish the budgets you will hold the build to (for example: shell under 300 KB transferred,
  Earth under 16 ms median frame at 390 px, ready under 1.5 s) and state plainly which
  budgets are met and which are not.

**Accept:** `PERFORMANCE.md` contains numbers produced by a script in `tools/`, and every
budget is marked met or missed. No adjective without a number.

### 7. Credential readiness without credentials

- `GET /api/system/config` returns, for every optional capability, the variable *names* it
  needs, whether they are present (booleans only), and what turns on when they are. Never a
  value, never a prefix, never a length.
- A committed `.env.example` listing every supported variable with a comment: what it enables,
  where it is issued, and whether it is required. No sample secret that looks real.
- Every blocked screen links to the exact checklist for its provider (`docs/PROVIDERS.md`):
  redirect URI to register, scopes requested, verification endpoint used, what will be stored,
  what will be shown, and how to disconnect and purge.
- Provide a single documented path to connect each of the four external families (model,
  news, market, cards) with the minimum steps, including how to test with a local stub the way
  `verify.mjs` does.

**Accept:** config endpoint proves presence-only (test with a canary value); `.env.example`
covers every variable the server reads and nothing it does not; each provider checklist names
a redirect URI that matches the one the server actually builds.

### 8. Documentation close-out

- `README.md`: rewrite to what the system does now, with the capability matrix summary, the
  five-minute install, the truth about limits, and where the reports live.
- `docs/INSTALL.md`: prerequisites, first-owner bootstrap, reverse proxy, TLS, service
  supervision, upgrade and rollback.
- `docs/OPERATIONS.md`: backup/restore drill, key rotation, vault key handling and what happens
  if it is lost, log locations, health checks, how to read a degraded status, incident steps.
- `docs/PROVIDERS.md`, `docs/SECURITY.md`, `docs/ACCESSIBILITY.md`, `docs/PERFORMANCE.md`,
  `docs/STATE.md` as above.
- `docs/API.md`: every route, every error code, every status value, checked against the
  server's registrations.
- `docs/PROMPT5-REPORT.md`: what changed, what was measured, what was tested, what is blocked,
  files touched, and the final definition-of-done table.

**Accept:** a new operator with only `README.md` and `docs/INSTALL.md` can start the server,
create the owner, take a backup, restore it into a second port, and shut down cleanly.

### 9. Verification expansion

Extend `verify.mjs` from 113 to **at least 140 checks**, each still booting its own isolated
server and throwaway database, all runnable in one command:

- release audit: state matrix matches the live probes; every capability resolves to a state
- export/delete/restore round trip; retention dry run; integrity check after restore
- authz/CSRF/rate-limit negatives on every mutating route; cross-account 404s
- secret canary test across logs, error bodies, export and HTML; vault key loss behaviour
- config endpoint leaks nothing; `.env.example` matches the server's variable reads
- graceful shutdown, job interruption recovery, hung-provider resilience
- a11y invariants that can be asserted without a browser (labels, focus order in markup,
  language, table headers, no `outline:none` without a replacement)
- performance smoke: the budgets in §6 measured on the verifier's own server
- previous 107 checks still pass unmodified in intent

**Accept:** `node verify.mjs` → at least 140 of 140, exit 0; output shows each section header;
no network access to real third parties is needed; the run is repeatable from a clean tree.

### 10. Final acceptance and close-out

Produce `docs/PROMPT5-REPORT.md` that answers, with evidence, all of:

1. Every capability in `STATE.md` has a state, a file and a route, and no state is overstated.
2. Backups restore, exports round-trip, deletion removes, retention respects dry-run.
3. Every mutating route is authenticated, CSRF-checked and owner-scoped.
4. No secret appears in a log, error, export or page (canary proof).
5. Graceful shutdown and interrupted-job recovery behave as described.
6. Accessibility, mobile widths and reduced motion are measured, with gaps named.
7. Performance numbers exist, budgets are marked met or missed.
8. A new operator can install, back up, verify, and roll back from the docs alone.
9. All external capabilities are `blocked` unless genuinely live this session.
10. `node verify.mjs` passes at the stated count and the earlier reports remain accurate.

End with a plain-language section titled **"What this is, and what it is not"** written for a
non-engineer: what they can do today, what needs a key or an account before it works, and the
one thing they must never assume (that a listed connection is a connected one).

---

## D. Acceptance gates

| # | Gate | Pass condition |
|---|---|---|
| 1 | No regression | All previous routes, screens and behaviours present; 113 earlier checks pass in intent |
| 2 | No new dependency | `package.json` has no `dependencies`; grep proves no CDN/build step |
| 3 | Honesty | No capability marked live without a real external call in the session |
| 4 | Data lifecycle | Export, delete, retention, backup, restore all exercised with evidence |
| 5 | Security | Authz, CSRF, rate limit, secret canary, header review all pass with negatives |
| 6 | Reliability | Shutdown, recovery and hung-provider behaviour proven on a live server |
| 7 | Accessibility | Keyboard path, labels, contrast ratios, reduced motion, 320 px recorded |
| 8 | Performance | Numbers from `tools/`, budgets marked met/missed |
| 9 | Operations | Install → backup → restore → shutdown from docs alone |
| 10 | Verification | ≥140/140, exit 0, repeatable, no real third-party calls |
| 11 | Documentation | README and every doc in §8 accurate as of this change |
| 12 | Scope | No new product feature, no redesign, no Prompt 6 work started |

## E. What Prompt 5 must not do

- Must not add a screen, a route for a new product idea, or a visual restyle.
- Must not add npm packages, a framework, a bundler, a CDN script or a web font.
- Must not "fix" a blocked capability by faking its data, or by calling it configured when it
  is not.
- Must not deploy, publish, push or migrate the live database without explicit instruction.
- Must not rewrite history in the earlier reports; add corrections with dates instead.
- Must not start Prompt 6.

## F. Environment limits you will hit

| Capability | Needs |
|---|---|
| Chat, agents, tasks, speech replies | `GEMINI_API_KEY` |
| Live OAuth connections | `ULTRON_OAUTH_<SLUG>_CLIENT_ID` / `ULTRON_OAUTH_<SLUG>_CLIENT_SECRET`, plus a public HTTPS origin for the callback |
| Live API-key verification | A key per provider; format-only checks stay `configured` |
| News, video, headlines | `ULTRON_NEWS_FEED_URL`, `ULTRON_NEWS_VIDEO_FEED_URL` |
| Prices, charts, portfolio | `ULTRON_MARKET_FEED_URL` |
| Trade bot state | `ULTRON_TRADING_BOT_ENDPOINT`; execution is not implemented and must stay unimplemented |
| Cards and linked balances | `ULTRON_CARDS_PROVIDER`, `_LINK_ENDPOINT`, `_SESSION_ENDPOINT`, `_API_KEY` |
| Real passkey ceremony | A browser and an authenticator device |
| Live microphone test | A browser with Web Speech API and a person to grant permission |

Every one of these may be exercised against a local contract stub, labelled
**contract-tested**, and nothing more.

## G. Definition of done

You are done when, and only when:

- `node verify.mjs` reports at least 140 of 140, exit 0, on a clean database;
- `docs/STATE.md` is a complete, evidence-backed matrix and every row is honest;
- export, deletion, retention, backup and restore have all been run and their results recorded;
- the security table covers every mutating route with negative tests, and the canary test
  shows zero leaks;
- shutdown, job recovery and hung-provider behaviour are proven on a running server;
- accessibility, mobile and reduced-motion results are recorded, with gaps named;
- performance numbers and budgets are recorded, with misses admitted;
- a new operator can install, back up, restore, verify and roll back using only the docs;
- no capability is described as connected, live or verified without a real call that proves it;
- the final message states plainly what was built, what was measured, what was tested, what is
  blocked, and what a reader should never assume;
- and Prompt 6 has not been started, because this is the last one.

One report, honest numbers, no new features. Finish the programme.
