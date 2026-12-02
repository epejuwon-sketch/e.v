# ULTRON OS — Prompt 4 implementation report

**Scope:** speech interface, integrations connection workflow, Earth visual, news video and
headlines, trading interface and bot status, finance cards and savings, mobile/UI, tests.

**State on entry:** Prompts 1–3 verified at 84/84 checks, schema 008.
**State at hand-off:** schema 009, **107 of 107 verification checks pass** (`node verify.mjs`, exit 0).
Prompt 5 was not started.

---

## 1. What was built

### 1.1 Microphone and speech (`public/app.js`, `public/index.html`, `public/styles.css`)

- A microphone button now sits in the top bar on every screen and opens the Speech workspace.
  `Speech` is also a navigation item, so it is reachable without the microphone.
- The Speech page has a central orb with five honest states: `idle`, `listening`, `hearing`,
  `processing`, `speaking`, plus `error`. Rings and motion only appear for the states that
  correspond to real browser speech events (`onstart`, `onsoundstart`, `onspeechend`,
  recognition results, utterance `onstart`/`onend`). At rest the orb is static: it does not
  pretend to listen.
- Recognition uses the browser's own Web Speech API. It starts **only** after an explicit
  click on `Start listening` or the microphone button, with `continuous = false` and one
  alternative.
- The recognised text is sent to the existing `/api/chat` route, so it uses the same NEON
  conversation, memory context and provider path as typed chat. The reply is shown as text
  and, when speech synthesis exists and "Speak replies aloud" is on, spoken locally by the
  device. `Stop` aborts recognition and cancels playback mid-sentence.
- Permission and failure states are specific: permission denied, no microphone, no speech,
  network/service failure, insecure origin, unsupported browser, synthesis failure. A typed
  fallback stays available and is labelled as typed.
- `permissions-policy` now allows `microphone=(self)`; camera, geolocation and payment stay
  disabled. Nothing is captured before the user acts.

**Not done / limits:** transcription quality is the browser vendor's, not ULTRON's. Browser
recognition may send audio to that vendor's service; the page says so. Firefox and many
Safari builds do not implement recognition, so the typed fallback is what they get. The
browser's microphone permission dialog cannot be automated in the verifier, so that prompt
was not clicked in tests.

### 1.2 Integrations — real connection workflow (`integrations.mjs`, `server.mjs`, `public/app.js`)

- A provider table covers all **40** catalogue entries with the method each provider actually
  supports: **27 OAuth**, **13 API key**. Each entry states its scopes, the permission it
  represents, the documentation URL, where the key is issued, how it can be verified, and
  the exact server variables required.
- OAuth: `POST /api/integrations/:slug/connect` mints a single-use `state` bound to the signed-in
  user (10-minute expiry, replay rejected), builds the provider's genuine authorize URL with
  the registered redirect `/api/integrations/oauth/callback`, requests only the listed scopes,
  adds PKCE S256 where the provider requires it (X), and returns the URL. The callback
  exchanges the code server-to-server, stores the token set in VAULT under
  `integration.<slug>`, then asks the provider's profile endpoint who authorised it. Only
  after that identity call succeeds is the connection `connected` with a `verified_at`.
  Without server client credentials the route answers `501 OAUTH_NOT_CONFIGURED` and names
  the variables; nothing is stored.
- API keys: `POST /api/integrations/:slug/credentials` checks the provider's key shape, calls
  one read-only verification endpoint where one exists, stores the credential in VAULT, and
  reports `connected` only if the provider accepted it. Otherwise it reports `configured` with
  the provider's refusal, and says so. `revalidate` re-runs the check; `disconnect` deletes
  the VAULT secret and the connection row.
- The browser never receives a secret: listings expose name, timestamps and status only.
  The audit subject is the provider slug, not the credential.
- The Connections UI is per provider: method badge, permission text, scopes, requirements,
  status, "Add key" or "Connect with provider", manage/verify/disconnect controls, and the
  documentation link. A catalogue row still says *registered* until a connection exists.

**Verified with a local contract stub:** the state machine, authorize URL shape, scopes,
redirect, PKCE challenge, code exchange, identity lookup, VAULT storage and the
"configured vs connected" distinction. **Not verified live:** no real OAuth app, token or
account was used, because none is configured on this server.

### 1.3 Earth (`public/globe-core.js`, `public/earth.js`, `public/earth-data.js`, `public/earth-texture.png`, `tools/build-earth*.mjs`)

- Coastlines come from Natural Earth 1:110m land (public domain, via world-atlas). A build
  script converts the TopoJSON to **114 rings / 2,138 points**, then paints a 1440×720
  equirectangular albedo map (ocean depth, latitude-driven land colour, relief noise, ice,
  coastal shelf and a darker shoreline) into a PNG served from this origin. Both artefacts
  are generated offline; the browser makes no third-party map request.
- The renderer projects each visible pixel back onto the sphere once per size, precomputes
  latitude row, texture column, Lambert shading and a rim term, then per frame only
  re-samples by longitude. Rotation is smooth, drag rotates, wheel/buttons zoom, arrow keys
  turn, `+`/`−` zoom, Reset restores the view.
- Lighting is a fixed view-space light: lit hemisphere, dark night side, atmospheric rim glow
  and limb line. Auto-rotation pauses for `prefers-reduced-motion`, when the canvas leaves
  the viewport, or when the tab is hidden; frames are capped at 30 fps and the internal
  resolution is capped (620 px wide, DPR ≤ 2) so a phone stays responsive. No overlays are
  drawn, and the label says so.

**Not done / limits:** this is a visual, not a live Earth. No borders, cities, weather,
traffic, flights, satellites or events exist, because no such source is connected. The
texture is stylised (biome bands + noise), not satellite imagery. I did not run a GPU
profile; the "mobile-friendly" claim rests on the resolution cap, frame cap and the phone
breakpoint, and on one rendered phone-width screenshot.

### 1.4 News — video and headlines (`news.mjs`, `server.mjs`, `public/app.js`)

- The News page now opens with a prominent **Play** button and a Headlines button.
- Play opens `#/news-video`. Video exists only when `ULTRON_NEWS_VIDEO_FEED_URL` is configured
  with an RSS/Atom feed whose items carry a real media enclosure (`media:content`,
  `enclosure`, or a YouTube link). The newest item by publisher date is played with native
  controls (or a privacy-referrer YouTube embed). Source, publication time and retrieval
  time are shown, and every item is labelled **recording, not a live stream** unless the
  publisher itself says otherwise; ULTRON never adds a "live" claim.
- Unsupported, stale, failed and unconfigured states are explicit. With no feed the page
  states that there is no broadcast to play and names the variable.
- At the bottom, "Connected news feeds" lists only feeds this server actually reads (the
  headline and video feeds), with their state and read time. A link to a news site ULTRON
  has not read is not presented as a live feed.
- `#/headlines` lists headline, source, publication time, freshness and a link to the
  original report, in a table that scrolls horizontally on small screens.
- CSP now permits `media-src https:`, `frame-src https:` and `img-src https:` for
  publisher-supplied video and posters; scripts remain same-origin only.

**Not verified live:** no real news publisher feed was used. The feed contract was verified
against a local RSS stub.

### 1.5 Trading (`market.mjs`, `workspaces.mjs`, `server.mjs`, `public/app.js`)

- Market overview, quote cards with price, currency, provider, timestamp and delayed flag,
  minimal SVG price charts drawn only from a provider-supplied `history` series, portfolio
  (cash, positions, cost basis, market value, a labelled computed unrealised difference) only
  when the provider supplies it, and the existing watchlist.
- **Trade Bot** opens a panel that reports configuration and runtime state separately:
  running, strategy, order permission. It says plainly that the screen is not a bot, that no
  strategy is started here, and lists what an automated strategy would require first.
  If a bot endpoint is configured it is queried read-only; an unreachable endpoint is
  reported as unreachable, never as running.
- **Start Trading** opens a workspace that names the environment (view-only unless a live
  provider with eligibility is configured), requires a ticked acknowledgement before the
  button works, records the acknowledgement, and states that no order was placed. There is
  **no order route on the server at all** — verified with a 404 probe.
- No balance, P&L, trade or price is invented; freshness and delay are shown per quote.

**Not verified live:** no licensed market feed or broker is connected. Charts and portfolio
were exercised with a local provider stub.

### 1.6 Finance — cards and savings (`cards.mjs`, `workspaces.mjs`, `server.mjs`, `public/app.js`)

- **Add Card** starts a provider-hosted linking session (POST to the configured provider
  contract) and opens the provider's HTTPS page. ULTRON has no field for a card number,
  CVV, PIN or bank password anywhere, and no database column that could hold one.
- Returning from the provider, "I completed the link" asks the provider for the approved
  masked facts (brand, last four, expiry, currency, available balance, verification time) and
  stores only those. Unsupported brands and invalid masked data are refused without storage.
- Cards render as a 3D-style visual with the real brand mark for Visa, Mastercard and
  American Express, masked identifier `•••• 4242`, expiry, provider, and an available
  balance only when the provider supplied it with a verification time.
- Savings: manual goals with target, saved amount, progress bar, and a clear separation
  between "manual figure" and "connected account". ULTRON does not hold, transfer or control
  money, and the page says so.
- Without a provider, Add Card is unavailable with an explanation and the variables an
  administrator must set; no card is invented.

**Not verified live:** no real card provider was connected. The workflow was verified end to
end against a local provider contract stub that returns masked facts; the test also inspects
`PRAGMA table_info(payment_cards)` to prove no sensitive column exists.

### 1.7 UI and mobile

All additions reuse the existing panel, pill, chip, table, field and button language; no
existing route, page or component was removed. New styles are responsive at 1020/820/520 px:
the voice layout stacks, the orb shrinks, quote and card grids become one column, the globe
keeps its controls and a 190 px minimum height, tables scroll inside their panel, and the
speech controls stay 34 px tall. Loading, empty, error and unavailable states exist on every
new screen. No control is decorative.

---

## 2. Test results (`node verify.mjs`)

**107 of 107 checks pass, exit 0.** This run starts three isolated servers (main, NEON with a
Gemini-contract stub, feature app with OAuth/news/market/card stubs) against throwaway
databases. 23 checks cover Prompt 4; 84 earlier checks still pass.

Prompt 4 checks, in order:

1. every integration declares the method it really uses, its permissions and how it verifies — PASS
2. OAuth without client credentials is refused and names the missing configuration — PASS
3. an API-key provider explains that it is not OAuth — PASS
4. a key with the wrong shape is refused before anything is stored — PASS
5. a stored API key goes into VAULT, is never returned, and is reported configured not connected — PASS
6. disconnecting deletes the stored credential and clears the connection — PASS
7. OAuth start builds the provider URL with state, scopes and the registered callback — PASS
8. OAuth with an unknown state is rejected and no credential is stored — PASS
9. the OAuth callback exchanges the code and only reports connected after the provider confirms the account — PASS
10. a PKCE provider is asked for a code challenge — PASS
11. news video is explicitly unavailable without a video feed — PASS
12. the configured video feed supplies the latest recording with its source and time — PASS
13. headlines carry the publisher, time, link and freshness — PASS
14. live feed links are limited to feeds this server actually reads — PASS
15. market data is shown with freshness, history and provider portfolio only — PASS
16. the trade bot reports runtime state and never claims to be running — PASS
17. Start Trading demands an acknowledgement and still places no order — PASS
18. card linking without a provider is unavailable and collects nothing — PASS
19. provider-hosted linking stores masked facts only and shows a 3D-ready card — PASS
20. savings goals are manual, labelled and separated from connected balances — PASS
21. the Speech page, microphone control and permission policy are wired — PASS
22. the Earth is real coastline geometry with lighting and no live overlay — PASS
23. the Prompt 4 screens are present in the shell without removing existing routes — PASS

### Acceptance gates from the brief

| # | Requirement | Status | Evidence |
|---|---|---|---|
| 1 | Microphone button navigation | Implemented, tested in browser | Screenshot `files/speech-page.png`; shell test 21 |
| 2 | Speech page loading and orb states | Implemented, partially tested | Page renders; states bound to events in code; mic permission prompt not automated |
| 3 | Microphone permission handling | Implemented, not exercised | Error mapping in code (`not-allowed`, `audio-capture`, `no-speech`, `network`, insecure origin); no device permission prompt in tests |
| 4 | Speech recognition and spoken response | Implemented, blocked live | Web Speech API + `/api/chat`; browser/TTS not exercised in this headless run; NEON itself has no key |
| 5 | Each integration's correct method | Implemented, tested | 40 specs: 27 OAuth / 13 API key; tests 1–3 |
| 6 | OAuth callback and verification | Implemented, contract-tested | Tests 7–10 against a local provider stub; no real provider |
| 7 | API-key validation and VAULT storage | Implemented, tested | Tests 4–6; secret absent from API, VAULT listing and audit |
| 8 | Earth rendering, interaction, mobile | Implemented, visually inspected | Screenshot `files/command-earth.png` at phone width; unit checks for poles, lighting, texture served |
| 9 | News Play navigation and playback | Implemented, contract-tested | Tests 11–12; playback itself not watched in a browser |
| 10 | News attribution and unavailable states | Implemented, tested | Tests 11–14 |
| 11 | Headlines subpage | Implemented, tested | Test 13 |
| 12 | Trading interface and chart integrity | Implemented, contract-tested | Test 15; chart drawn only from supplied history |
| 13 | Trade Bot status accuracy | Implemented, tested | Test 16 |
| 14 | Start Trading safeguards | Implemented, tested | Test 17; no order route exists (404) |
| 15 | Finance card-linking workflow | Implemented, contract-tested | Tests 18–19 |
| 16 | 3D card display and masked information | Implemented, contract-tested | Test 19; visual not screenshot |
| 17 | Balance and savings accuracy | Implemented, tested | Test 20; balances only from provider, savings manual |
| 18 | Mobile responsiveness | Implemented, partially inspected | Phone-width screenshot of Command and Speech; breakpoints added; no full device sweep |
| 19 | Existing UI regression | Tested | 84 earlier checks pass; all previous routes still present (test 23) |

---

## 3. Verification vocabulary

- **Implemented** — the code path exists and is reachable.
- **Tested** — exercised by `verify.mjs` against a throwaway database.
- **Contract-tested** — exercised against a local stub that implements the provider's
  documented shape. This proves ULTRON's side; it does not prove the provider's.
- **Live verified** — not used for any Prompt 4 integration. No real external account was
  connected, so no connection is reported as live.
- **Blocked** — depends on an operator credential or key that is not present.

## 4. Outstanding blockers

| Capability | Blocker |
|---|---|
| Any live OAuth integration | Provider app registration + `ULTRON_OAUTH_<PROVIDER>_CLIENT_ID` / `_CLIENT_SECRET` (and a public HTTPS origin for the callback) |
| Live API-key verification | A key for that provider; keys pass format checks but "connected" requires the provider to accept it |
| News and breaking headlines | `ULTRON_NEWS_FEED_URL` |
| Video news | `ULTRON_NEWS_VIDEO_FEED_URL` with media enclosures |
| Prices, charts, portfolio | `ULTRON_MARKET_FEED_URL` (licensed JSON source) |
| Trade bot | `ULTRON_TRADING_BOT_ENDPOINT` / `_KEY`; execution additionally needs a mandate, eligibility and an order API that this build does not implement |
| Live trading | Not available by design: no order route, no eligibility flow, no provider mandate |
| Card linking, 3D card, bank balance | `ULTRON_CARDS_PROVIDER`, `_LINK_ENDPOINT`, `_SESSION_ENDPOINT`, `_API_KEY` from a compliant provider |
| Speech conversation replies | `GEMINI_API_KEY` (otherwise the orb listens but there is no model to answer) |
| Real-device speech test | A browser with Web Speech API, a microphone and a user to grant permission |

No fabricated substitute was added for any of the above.

## 5. Exact files changed

**New**

- `integrations.mjs` — 40 provider specs, OAuth state/PKCE/token/identity flow, API-key validation, VAULT storage, disconnect.
- `cards.mjs` — provider-hosted card linking contract, masked card storage, brand handling.
- `public/earth.js` — textured sphere renderer, lighting, zoom/rotate controls, reduced motion, perf caps.
- `public/earth-data.js` — generated coastline rings (Natural Earth 110m).
- `public/earth-texture.png` — generated 1440×720 albedo map.
- `tools/build-earth.mjs` — offline coastline converter.
- `tools/build-earth-texture.mjs` — offline PNG texture painter.
- `docs/PROMPT4-REPORT.md` — this report.
- `files/command-earth.png`, `files/speech-page.png`, `files/trading-page.png` — phone-width screenshots taken during review.

**Modified**

- `migrations.mjs` — migration 009: `integration_connections`, `oauth_states`, `payment_cards`, `savings_goals`, `trading_sessions`.
- `server.mjs` — integration routes (OAuth start/callback, credentials, revalidate, disconnect), news video/headlines, trading bot/session, card and savings routes, CSP for media, `microphone=(self)`.
- `public/index.html` — microphone button, Speech nav item, stylesheet version.
- `public/app.js` — speech workspace and controller, provider connection panel and actions, Earth integration, news video and headlines views, trading interface and panels, finance cards/savings, mobile handlers.
- `public/styles.css` — voice orb/states, video stage, quote cards and charts, 3D card and brand marks, savings progress, connect panel, globe controls, responsive rules.
- `public/globe-core.js` — inverse projection, texture sampling, lighting functions (existing exports preserved).
- `news.mjs` — media-enclosure parsing, video snapshot, headlines snapshot, configured-feed list.
- `market.mjs` — price history, provider portfolio, bot status, trading environment, chart model.
- `workspaces.mjs` — savings goals and trading session records.
- `verify.mjs` — three-server runner, local OAuth/news/market/card stubs, 23 Prompt 4 checks, migration count updated, connect-attempt check rewritten for the real workflow.
- `docs/API.md` — Prompt 4 endpoints.

## 6. Honest summary

The speech page, the 40-provider connection workflows, the textured Earth, video news,
headlines, the trading interface with a non-running bot, and provider-gated card linking are
all implemented and covered by automated checks. None of the external connections is live:
this deployment has no provider credentials, so everything external reports `configured`,
`unavailable` or `blocked`, and no balance, price, headline, card or connection is invented.
The Visual checks covered Command, Speech and Trading at phone width; the news video player,
the 3D card and the finance screens were not looked at in a browser, and no real microphone
or voice playback was exercised.
