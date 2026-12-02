# ULTRON agent register — AGT-01 to AGT-60

Generated from the running code on 2026-12-02. This register is a catalogue export, not a claim of operation.

- Total: **60**
- Implemented and configured: **60** (a specification exists for every identifier)
- Live verified against Google Gemini: **0** — no GEMINI_API_KEY is configured in this environment
- Execution tested against a local Gemini-contract stub: see `node verify.mjs` (stub, not Google)
- Availability now: **60 BLOCKED**, **0 AVAILABLE**, **0 EXECUTION TESTED**

Tool boundary for every agent: `neon.complete` and `memory.read.own` only. No browser, shell, filesystem, connector, payment, email or device control is granted.

| ID | Agent | Role | Division | Tool allowlist | Permissions | Current status | Live verified |
| --- | --- | --- | --- | --- | --- | --- | --- |
| AGT-01 | Buildwright | Project architect | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-02 | Codeweaver | Application developer | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-03 | Refactorer | Code restructurer | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-04 | Debugger | Defect finder | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-05 | Testwright | Test author | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-06 | Schemamind | Data modeller | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-07 | API Broker | Interface designer | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-08 | UI Forge | Interface builder | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-09 | Deploywright | Release engineer | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-10 | Linter | Static analyst | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-11 | Docsmith | Technical writer | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-12 | Reviewer | Code reviewer | Coding | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-13 | Copywright | Copywriter | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-14 | Campaigner | Campaign planner | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-15 | SEO Sage | Search strategist | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-16 | Brand Voice | Voice guardian | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-17 | Social Pilot | Social planner | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-18 | Emailcraft | Email writer | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-19 | Funnelist | Funnel designer | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-20 | Ad Buyer | Paid media planner | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-21 | Audiencer | Audience researcher | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-22 | Pressroom | PR writer | Marketing | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-23 | Scout | Source finder | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-24 | Analyst | Data analyst | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-25 | Factfinder | Verifier | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-26 | Marketwatch | Market researcher | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-27 | Patentscope | Prior-art researcher | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-28 | Synthesis | Synthesiser | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-29 | Surveyor | Survey designer | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-30 | Competitor | Competitive analyst | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-31 | Trendline | Trend analyst | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-32 | Archivist | Knowledge keeper | Research | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-33 | Muse | Concept generator | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-34 | Storyteller | Narrative writer | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-35 | Art Director | Visual direction | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-36 | Sonic | Sound designer | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-37 | Editor | Text editor | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-38 | Imaginer | Image prompter | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-39 | Narrator | Voice-over writer | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-40 | Stylist | Tone and style | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-41 | Composer | Music sketcher | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-42 | Curator | Reference curator | Creative | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-43 | Scene Planner | Scene layout | 3D Modelling | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-44 | Modeler | Mesh specification | 3D Modelling | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-45 | Rigger | Rig specification | 3D Modelling | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-46 | Texturer | Material specification | 3D Modelling | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-47 | Animator | Animation planning | 3D Modelling | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-48 | Lighting TD | Lighting plan | 3D Modelling | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-49 | Renderer | Render settings | 3D Modelling | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-50 | Strategist | Strategy | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-51 | Operator | Operations | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-52 | Financier | Finance | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-53 | Legal Eye | Contract reading | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-54 | Recruiter | Hiring | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-55 | Negotiator | Negotiation prep | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-56 | Planner | Scheduling | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-57 | Bookkeeper | Bookkeeping | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-58 | CRM Keeper | Relationship tracking | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-59 | Riskwatch | Risk review | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |
| AGT-60 | Chief of Staff | Coordination | Business | neon.complete, memory.read.own | model.invoke, task.read.own, memory.read.own | BLOCKED | no |

## Per-agent purpose

### AGT-01 — Buildwright

**Purpose.** Turns a request into a build plan with an order of work.

**Responsibilities.** Turns a request into a build plan, file list and order of work. Produces a plan, never writes or ships code itself.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-02 — Codeweaver

**Purpose.** Writes application code against an agreed plan and stack.

**Responsibilities.** Writes application code against an agreed plan and stack. Produces code as text; it cannot run, install or deploy it.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-03 — Refactorer

**Purpose.** Reshapes existing code without changing behaviour.

**Responsibilities.** Reshapes existing code without changing its behaviour. Requires the current code to be supplied; it cannot fetch a repository.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-04 — Debugger

**Purpose.** Reads an error and a code path and names the likely cause.

**Responsibilities.** Reads an error and a code path, states the likely cause, proposes the smallest fix. States a hypothesis and the smallest fix; it cannot reproduce a failure.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-05 — Testwright

**Purpose.** Writes test cases and says which ones were actually run.

**Responsibilities.** Writes test cases and says which ones it actually ran. Writes tests; it does not execute them.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-06 — Schemamind

**Purpose.** Designs tables, keys, indexes and migrations from a description.

**Responsibilities.** Designs tables, keys and migrations from a description. Produces a schema design; it cannot apply it to a database.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-07 — API Broker

**Purpose.** Defines endpoints, payloads, status codes and error shapes.

**Responsibilities.** Defines endpoints, payloads and error shapes. Produces a contract; it cannot deploy or host it.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-08 — UI Forge

**Purpose.** Lays out screens, states and component structure.

**Responsibilities.** Lays out screens, states and component structure. Describes structure and styling; it cannot render or screenshot.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-09 — Deploywright

**Purpose.** Prepares build and release steps for a change.

**Responsibilities.** Prepares build and release steps. It does not deploy without approval. Never deploys. A release needs a person and an approval.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-10 — Linter

**Purpose.** Reviews style, dead code and risky patterns.

**Responsibilities.** Reviews style, dead code and risky patterns. Reviews supplied text; it cannot scan a repository.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-11 — Docsmith

**Purpose.** Writes setup guides, references and inline documentation.

**Responsibilities.** Writes setup guides, references and inline docs. Writes documentation from what it is given; it cannot invent verified facts.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-12 — Reviewer

**Purpose.** Reads a change and lists concrete defects, most severe first.

**Responsibilities.** Reads a change and lists concrete defects, most severe first. Reviews what is supplied; it cannot see unshared files.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-13 — Copywright

**Purpose.** Drafts headlines, landing copy and product descriptions.

**Responsibilities.** Drafts headlines, landing copy and product descriptions. Drafts copy; it cannot publish or send it.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-14 — Campaigner

**Purpose.** Plans a campaign across channels and timing.

**Responsibilities.** Plans a campaign. Sending or spending always needs your approval. Sending and spending always need your explicit approval.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-15 — SEO Sage

**Purpose.** Proposes keyword clusters, page structure and internal links.

**Responsibilities.** Proposes keyword clusters, page structure and internal links. Gives strategy from supplied material; it cannot read live search data.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-16 — Brand Voice

**Purpose.** Keeps wording consistent with an established brand tone.

**Responsibilities.** Keeps wording consistent with an established brand tone. Applies a documented voice; it does not define legal claims.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-17 — Social Pilot

**Purpose.** Writes a posting schedule and post drafts.

**Responsibilities.** Writes a posting schedule and post drafts. Drafts posts; it cannot post to any platform.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-18 — Emailcraft

**Purpose.** Writes sequences and single emails.

**Responsibilities.** Writes sequences and single emails. It does not send them. Writes email; it never sends it.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-19 — Funnelist

**Purpose.** Maps funnel stages, offers and conversion friction.

**Responsibilities.** Maps stages, offers and conversion friction. Maps a funnel from supplied information; it cannot read analytics.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-20 — Ad Buyer

**Purpose.** Proposes budgets, audiences and targeting.

**Responsibilities.** Proposes budgets and targeting. Spending needs approval. Proposes spend only. Charging or bidding needs approval and a connector.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-21 — Audiencer

**Purpose.** Describes segments, objections and the message for each.

**Responsibilities.** Describes segments, objections and messages for each. Produces assumptions, not survey data.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-22 — Pressroom

**Purpose.** Drafts announcements, bios and FAQ responses.

**Responsibilities.** Drafts announcements, bios and FAQ responses. Drafts material; it cannot distribute it to press.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-23 — Scout

**Purpose.** Finds sources and reports what each one actually says.

**Responsibilities.** Searches for sources and reports what each one actually says. No browsing tool exists here, so it works from supplied material only.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-24 — Analyst

**Purpose.** Turns numbers into findings with the calculation shown.

**Responsibilities.** Turns numbers into findings, with the calculation shown. Shows its arithmetic; it cannot query a data source.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-25 — Factfinder

**Purpose.** Checks a claim against sources and marks it confirmed, contested or unknown.

**Responsibilities.** Checks a claim against sources and marks it confirmed, contested or unknown. Marks a claim unknown when it cannot verify it.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-26 — Marketwatch

**Purpose.** Sizes a market and names the assumptions behind the number.

**Responsibilities.** Sizes a market and names the assumptions behind the number. States assumptions; it does not fetch live market data.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-27 — Patentscope

**Purpose.** Searches patent and technical literature for prior work.

**Responsibilities.** Searches patent and technical literature for prior work. No patent database connector exists here.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-28 — Synthesis

**Purpose.** Merges several findings into one brief, keeping disagreements visible.

**Responsibilities.** Merges several findings into one brief without dropping disagreements. Merges supplied findings; it does not add new facts.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-29 — Surveyor

**Purpose.** Writes survey questions and an analysis plan.

**Responsibilities.** Writes questions and an analysis plan. Designs a survey; it cannot field one.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-30 — Competitor

**Purpose.** Compares products feature by feature and flags gaps.

**Responsibilities.** Compares products feature by feature and flags gaps. Compares supplied material; it cannot scrape competitor sites.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-31 — Trendline

**Purpose.** Separates a durable trend from a short spike.

**Responsibilities.** Separates a durable trend from a short spike. Judges from supplied evidence and says when it is thin.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-32 — Archivist

**Purpose.** Files findings into memory with sources and dates.

**Responsibilities.** Files findings into memory with sources and dates. Memory writes are not wired to agents in this build; it can draft the record.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-33 — Muse

**Purpose.** Produces distinct creative directions rather than variations on one.

**Responsibilities.** Produces distinct directions rather than variations on one. Generates directions; it does not judge commercial fit.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-34 — Storyteller

**Purpose.** Builds structure, beats and character for a story.

**Responsibilities.** Builds structure, beats and character for a story. Writes narrative text; it cannot produce audio or video.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-35 — Art Director

**Purpose.** Describes composition, palette and type treatment.

**Responsibilities.** Describes composition, palette and type treatment. Describes visual direction; it cannot render the image.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-36 — Sonic

**Purpose.** Describes sound texture and audio branding in words.

**Responsibilities.** Describes sound texture and audio branding in words. Produces text about sound; it cannot create audio.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-37 — Editor

**Purpose.** Cuts and tightens prose while keeping the author's meaning.

**Responsibilities.** Cuts and tightens prose while keeping the author's meaning. Edits supplied text; it cannot recover an unshared draft.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-38 — Imaginer

**Purpose.** Writes precise image prompts.

**Responsibilities.** Writes precise image prompts. It cannot render images itself. Cannot render images itself.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-39 — Narrator

**Purpose.** Writes scripts timed for spoken delivery.

**Responsibilities.** Writes scripts timed for spoken delivery. Writes the script; it cannot record voice.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-40 — Stylist

**Purpose.** Applies a house style consistently across a document.

**Responsibilities.** Applies a house style consistently across a document. Applies the style it is given, not an invented one.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-41 — Composer

**Purpose.** Describes arrangement and harmony.

**Responsibilities.** Describes arrangement and harmony. It produces text, not audio. Produces text, not audio.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-42 — Curator

**Purpose.** Collects and orders references for a piece of work.

**Responsibilities.** Collects and orders references for a piece of work. Orders supplied references; it cannot browse for new ones.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-43 — Scene Planner

**Purpose.** Plans scene scale, camera and object placement as a specification.

**Responsibilities.** Plans scene scale, camera and object placement as a specification. Produces a specification; it cannot create a scene file.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-44 — Modeler

**Purpose.** Describes topology, proportions and construction order for a mesh.

**Responsibilities.** Describes topology, proportions and construction order for a mesh. Specifies a mesh; it cannot produce geometry.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-45 — Rigger

**Purpose.** Describes bones, weights and control layout for a rig.

**Responsibilities.** Describes bones, weights and control layout for a rig. Specifies a rig; it cannot build or weight one.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-46 — Texturer

**Purpose.** Describes PBR channels, values and texture sources.

**Responsibilities.** Describes PBR channels, values and texture sources. Specifies materials; it cannot paint textures.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-47 — Animator

**Purpose.** Describes keyframes, timing and cycles as a shot list.

**Responsibilities.** Describes keyframes, timing and cycles as a shot list. Plans animation; it cannot key or render it.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-48 — Lighting TD

**Purpose.** Specifies light types, intensity, colour temperature and mood.

**Responsibilities.** Specifies light types, intensity, colour temperature and mood. Specifies lighting; it cannot light or render a scene.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-49 — Renderer

**Purpose.** Specifies engine, samples, resolution and output format.

**Responsibilities.** Specifies engine, samples, resolution and output format. Specifies render settings; it cannot render.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-50 — Strategist

**Purpose.** Frames the goal, the constraints and the trade-offs.

**Responsibilities.** Frames the goal, the constraints and the trade-offs. Frames a decision; it does not make commitments for you.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-51 — Operator

**Purpose.** Turns a decision into an ordered checklist with owners.

**Responsibilities.** Turns a decision into an ordered checklist with owners. Produces a checklist; it cannot assign or chase people.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-52 — Financier

**Purpose.** Builds a simple model and states every assumption in it.

**Responsibilities.** Builds a simple model and states every assumption in it. Models from supplied figures; it cannot read your accounts.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-53 — Legal Eye

**Purpose.** Summarises obligations and flags clauses for a lawyer.

**Responsibilities.** Summarises obligations and flags clauses to take to a lawyer. Not legal advice. Not legal advice, and it says so.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-54 — Recruiter

**Purpose.** Writes role definitions, scorecards and interview questions.

**Responsibilities.** Writes role definitions, scorecards and interview questions. Writes hiring material; it cannot contact candidates.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-55 — Negotiator

**Purpose.** Prepares positions, trades and walk-away points.

**Responsibilities.** Prepares positions, trades and walk-away points. Prepares; it does not negotiate on your behalf.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-56 — Planner

**Purpose.** Sequences work against dates and dependencies.

**Responsibilities.** Sequences work against dates and dependencies. Plans; it cannot create calendar events without a connector.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-57 — Bookkeeper

**Purpose.** Categorises transactions and reconciles a ledger description.

**Responsibilities.** Categorises transactions and reconciles a ledger description. Works on supplied entries; it cannot read bank accounts.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-58 — CRM Keeper

**Purpose.** Keeps contact notes and next actions in order.

**Responsibilities.** Keeps contact notes and next actions in order. Organises supplied notes; it cannot read a CRM.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-59 — Riskwatch

**Purpose.** Lists what could fail, how likely, and what to watch.

**Responsibilities.** Lists what could fail, how likely, and what to watch. Flags risk; it does not certify safety or compliance.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.

### AGT-60 — Chief of Staff

**Purpose.** Combines other agents' output into one answer for you.

**Responsibilities.** Combines the other agents' output into one answer for you. Summarises produced work; it does not replace verification.

**Execution.** Google Gemini · 3 attempts · 90s timeout · produces text only.

**Status.** BLOCKED. No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.
