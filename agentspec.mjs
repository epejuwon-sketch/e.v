// AGENT SPECIFICATIONS - the full 60-agent catalogue, enriched rather than replaced.
//
// The identifiers, names, roles and capabilities come from registry.mjs. This file
// adds what an operator needs before trusting an agent: purpose, responsibilities,
// the exact tools it may use, its permissions, its input and output shape, its
// execution limits, and its truthful status.
//
// The tool list is short because ULTRON's tool surface is short. No external
// connector exists in this build, so no agent is given one. An agent may ask the
// reasoning model for text and read the owner's own memory; nothing else.
//
// Status is derived from evidence, never from being listed:
//   REGISTERED      in the catalogue, never configured or run
//   CONFIGURED      every required field is present
//   AVAILABLE       runnable now (a model is configured)
//   EXECUTION TESTED a recorded execution finished and passed verification
//   LIVE VERIFIED   a verified execution on the live provider — never claimed here
//   DEGRADED        its most recent execution failed
//   BLOCKED         a required dependency is missing
//   FAILED          its most recent execution failed and exhausted its retries

import { all, get } from './db.mjs';
import { ROSTER } from './registry.mjs';
import * as neon from './neon.mjs';

const DIVISION_LABELS = {
  coding: 'Coding',
  marketing: 'Marketing',
  research: 'Research',
  creative: 'Creative',
  '3d': '3D Modelling',
  business: 'Business',
};

// [purpose, explicit limit] per slug. The limit is a responsibility in its own
// right: stating what an agent will not do is what keeps its claims honest.
const DETAIL = {
  // ---- coding
  buildwright: ['Turns a request into a build plan with an order of work.', 'Produces a plan, never writes or ships code itself.'],
  codeweaver: ['Writes application code against an agreed plan and stack.', 'Produces code as text; it cannot run, install or deploy it.'],
  refactorer: ['Reshapes existing code without changing behaviour.', 'Requires the current code to be supplied; it cannot fetch a repository.'],
  debugger: ['Reads an error and a code path and names the likely cause.', 'States a hypothesis and the smallest fix; it cannot reproduce a failure.'],
  testwright: ['Writes test cases and says which ones were actually run.', 'Writes tests; it does not execute them.'],
  schemamind: ['Designs tables, keys, indexes and migrations from a description.', 'Produces a schema design; it cannot apply it to a database.'],
  apibroker: ['Defines endpoints, payloads, status codes and error shapes.', 'Produces a contract; it cannot deploy or host it.'],
  uiforge: ['Lays out screens, states and component structure.', 'Describes structure and styling; it cannot render or screenshot.'],
  deploywright: ['Prepares build and release steps for a change.', 'Never deploys. A release needs a person and an approval.'],
  linter: ['Reviews style, dead code and risky patterns.', 'Reviews supplied text; it cannot scan a repository.'],
  docsmith: ['Writes setup guides, references and inline documentation.', 'Writes documentation from what it is given; it cannot invent verified facts.'],
  reviewer: ['Reads a change and lists concrete defects, most severe first.', 'Reviews what is supplied; it cannot see unshared files.'],

  // ---- marketing
  copywright: ['Drafts headlines, landing copy and product descriptions.', 'Drafts copy; it cannot publish or send it.'],
  campaigner: ['Plans a campaign across channels and timing.', 'Sending and spending always need your explicit approval.'],
  seosage: ['Proposes keyword clusters, page structure and internal links.', 'Gives strategy from supplied material; it cannot read live search data.'],
  brandvoice: ['Keeps wording consistent with an established brand tone.', 'Applies a documented voice; it does not define legal claims.'],
  socialpilot: ['Writes a posting schedule and post drafts.', 'Drafts posts; it cannot post to any platform.'],
  emailcraft: ['Writes sequences and single emails.', 'Writes email; it never sends it.'],
  funnelist: ['Maps funnel stages, offers and conversion friction.', 'Maps a funnel from supplied information; it cannot read analytics.'],
  adbuyer: ['Proposes budgets, audiences and targeting.', 'Proposes spend only. Charging or bidding needs approval and a connector.'],
  audiencer: ['Describes segments, objections and the message for each.', 'Produces assumptions, not survey data.'],
  pressroom: ['Drafts announcements, bios and FAQ responses.', 'Drafts material; it cannot distribute it to press.'],

  // ---- research
  scout: ['Finds sources and reports what each one actually says.', 'No browsing tool exists here, so it works from supplied material only.'],
  analyst: ['Turns numbers into findings with the calculation shown.', 'Shows its arithmetic; it cannot query a data source.'],
  factfinder: ['Checks a claim against sources and marks it confirmed, contested or unknown.', 'Marks a claim unknown when it cannot verify it.'],
  marketwatch: ['Sizes a market and names the assumptions behind the number.', 'States assumptions; it does not fetch live market data.'],
  patentscope: ['Searches patent and technical literature for prior work.', 'No patent database connector exists here.'],
  synthesis: ['Merges several findings into one brief, keeping disagreements visible.', 'Merges supplied findings; it does not add new facts.'],
  surveyor: ['Writes survey questions and an analysis plan.', 'Designs a survey; it cannot field one.'],
  competitor: ['Compares products feature by feature and flags gaps.', 'Compares supplied material; it cannot scrape competitor sites.'],
  trendline: ['Separates a durable trend from a short spike.', 'Judges from supplied evidence and says when it is thin.'],
  archivist: ['Files findings into memory with sources and dates.', 'Memory writes are not wired to agents in this build; it can draft the record.'],

  // ---- creative
  muse: ['Produces distinct creative directions rather than variations on one.', 'Generates directions; it does not judge commercial fit.'],
  storyteller: ['Builds structure, beats and character for a story.', 'Writes narrative text; it cannot produce audio or video.'],
  artdirector: ['Describes composition, palette and type treatment.', 'Describes visual direction; it cannot render the image.'],
  sonic: ['Describes sound texture and audio branding in words.', 'Produces text about sound; it cannot create audio.'],
  editor: ['Cuts and tightens prose while keeping the author\'s meaning.', 'Edits supplied text; it cannot recover an unshared draft.'],
  imaginer: ['Writes precise image prompts.', 'Cannot render images itself.'],
  narrator: ['Writes scripts timed for spoken delivery.', 'Writes the script; it cannot record voice.'],
  stylist: ['Applies a house style consistently across a document.', 'Applies the style it is given, not an invented one.'],
  composer: ['Describes arrangement and harmony.', 'Produces text, not audio.'],
  curator: ['Collects and orders references for a piece of work.', 'Orders supplied references; it cannot browse for new ones.'],

  // ---- 3d
  sceneplanner: ['Plans scene scale, camera and object placement as a specification.', 'Produces a specification; it cannot create a scene file.'],
  modeler: ['Describes topology, proportions and construction order for a mesh.', 'Specifies a mesh; it cannot produce geometry.'],
  rigger: ['Describes bones, weights and control layout for a rig.', 'Specifies a rig; it cannot build or weight one.'],
  texturer: ['Describes PBR channels, values and texture sources.', 'Specifies materials; it cannot paint textures.'],
  animator: ['Describes keyframes, timing and cycles as a shot list.', 'Plans animation; it cannot key or render it.'],
  lighting: ['Specifies light types, intensity, colour temperature and mood.', 'Specifies lighting; it cannot light or render a scene.'],
  renderer: ['Specifies engine, samples, resolution and output format.', 'Specifies render settings; it cannot render.'],

  // ---- business
  strategist: ['Frames the goal, the constraints and the trade-offs.', 'Frames a decision; it does not make commitments for you.'],
  operator: ['Turns a decision into an ordered checklist with owners.', 'Produces a checklist; it cannot assign or chase people.'],
  financier: ['Builds a simple model and states every assumption in it.', 'Models from supplied figures; it cannot read your accounts.'],
  legaleye: ['Summarises obligations and flags clauses for a lawyer.', 'Not legal advice, and it says so.'],
  recruiter: ['Writes role definitions, scorecards and interview questions.', 'Writes hiring material; it cannot contact candidates.'],
  negotiator: ['Prepares positions, trades and walk-away points.', 'Prepares; it does not negotiate on your behalf.'],
  planner: ['Sequences work against dates and dependencies.', 'Plans; it cannot create calendar events without a connector.'],
  bookkeeper: ['Categorises transactions and reconciles a ledger description.', 'Works on supplied entries; it cannot read bank accounts.'],
  crmkeeper: ['Keeps contact notes and next actions in order.', 'Organises supplied notes; it cannot read a CRM.'],
  riskwatch: ['Lists what could fail, how likely, and what to watch.', 'Flags risk; it does not certify safety or compliance.'],
  chiefofstaff: ['Combines other agents\' output into one answer for you.', 'Summarises produced work; it does not replace verification.'],
};

const TOOLS = ['neon.complete', 'memory.read.own'];
const PERMISSIONS = ['model.invoke', 'task.read.own', 'memory.read.own'];
const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    request: { type: 'string', minLength: 1, maxLength: 8000 },
    context: { type: 'string', maxLength: 12000, description: 'Material supplied by the task or a dependency.' },
  },
  required: ['request'],
};
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'Drafted text, labelled simulated.' },
    simulated: { type: 'boolean', const: true },
  },
  required: ['text', 'simulated'],
};

const AGENTS = ROSTER.map(([slug, name, role, capability, mode], index) => {
  const division = divisionOf(slug);
  const [purpose, limit] = DETAIL[slug] || [capability, 'Produces text only.'];
  return {
    id: `AGT-${String(index + 1).padStart(2, '0')}`,
    slug,
    name,
    role,
    capability,
    mode,
    division,
    divisionLabel: DIVISION_LABELS[division] || division,
    description: `${name} is the ${role.toLowerCase()} in the ${DIVISION_LABELS[division] || division} division. ${capability}`,
    purpose,
    responsibilities: [capability, limit],
    capabilities: [capability],
    tools: [...TOOLS],
    permissions: [...PERMISSIONS],
    inputSchema: INPUT_SCHEMA,
    outputSchema: OUTPUT_SCHEMA,
    execution: {
      provider: 'Google Gemini',
      maxAttempts: 3,
      timeoutMs: 90_000,
      parallelSafe: true,
      producesTextOnly: true,
      approvalEffects: ['publish', 'spend', 'delete', 'send'],
    },
    configuration: 'CONFIGURED',
  };
});

const BY_SLUG = new Map(AGENTS.map((agent) => [agent.slug, agent]));
const BY_ID = new Map(AGENTS.map((agent) => [agent.id, agent]));

function divisionOf(slug) {
  const DIVISIONS = {
    coding: ['buildwright', 'codeweaver', 'refactorer', 'debugger', 'testwright', 'schemamind', 'apibroker', 'uiforge', 'deploywright', 'linter', 'docsmith', 'reviewer'],
    marketing: ['copywright', 'campaigner', 'seosage', 'brandvoice', 'socialpilot', 'emailcraft', 'funnelist', 'adbuyer', 'audiencer', 'pressroom'],
    research: ['scout', 'analyst', 'factfinder', 'marketwatch', 'patentscope', 'synthesis', 'surveyor', 'competitor', 'trendline', 'archivist'],
    creative: ['muse', 'storyteller', 'artdirector', 'sonic', 'editor', 'imaginer', 'narrator', 'stylist', 'composer', 'curator'],
    '3d': ['sceneplanner', 'modeler', 'rigger', 'texturer', 'animator', 'lighting', 'renderer'],
    business: ['strategist', 'operator', 'financier', 'legaleye', 'recruiter', 'negotiator', 'planner', 'bookkeeper', 'crmkeeper', 'riskwatch', 'chiefofstaff'],
  };
  for (const [division, slugs] of Object.entries(DIVISIONS)) {
    if (slugs.includes(slug)) return division;
  }
  return 'business';
}

export function getSpec(slug) {
  return BY_SLUG.get(String(slug || '').trim()) || null;
}

export function getSpecById(id) {
  return BY_ID.get(String(id || '').trim().toUpperCase()) || null;
}

export function lastRunFor(userId, slug, taskId = null) {
  const row = taskId
    ? get(
      'SELECT * FROM agent_runs WHERE user_id = ? AND agent_slug = ? AND task_id = ? ORDER BY created_at DESC LIMIT 1',
      userId, slug, taskId
    )
    : get(
      'SELECT * FROM agent_runs WHERE user_id = ? AND agent_slug = ? ORDER BY created_at DESC LIMIT 1',
      userId, slug
    );
  return row || null;
}

function statusOf(slug, userId, modelConfigured) {
  const last = userId ? lastRunFor(userId, slug) : null;
  const lastView = last
    ? {
      id: last.id,
      taskId: last.task_id,
      status: last.status,
      latencyMs: last.latency_ms,
      attempts: last.attempts,
      verification: last.verification,
      error: last.error,
      at: last.created_at,
    }
    : null;

  if (!modelConfigured) {
    return {
      status: 'BLOCKED',
      health: 'blocked',
      available: false,
      liveVerified: false,
      lastExecution: lastView,
      statusDetail: 'No reasoning model is configured, so this agent cannot execute. Set GEMINI_API_KEY or the VAULT system secret.',
    };
  }
  if (last?.status === 'failed') {
    return {
      status: 'DEGRADED',
      health: 'degraded',
      available: true,
      liveVerified: false,
      lastExecution: lastView,
      statusDetail: 'Its most recent execution failed. The error is recorded in the run history.',
    };
  }
  if (last?.status === 'done' && last.verification === 'passed') {
    return {
      status: 'EXECUTION TESTED',
      health: 'ok',
      available: true,
      liveVerified: false,
      lastExecution: lastView,
      statusDetail: 'A recorded execution finished and passed verification. This is not a claim that a live Gemini call was verified.',
    };
  }
  return {
    status: 'AVAILABLE',
    health: 'ok',
    available: true,
    liveVerified: false,
    lastExecution: lastView,
    statusDetail: 'Runnable now. No execution has been recorded for this account yet.',
  };
}

const BLOCKERS = [
  'No external tool connector exists in this build: this agent cannot browse, run commands, or touch an account.',
  'A live Gemini call is not verified without GEMINI_API_KEY.',
];

export function listAgentSpecs(userId = null) {
  const modelConfigured = neon.isConfigured();
  return AGENTS.map((agent) => {
    const status = statusOf(agent.slug, userId, modelConfigured);
    return {
      ...agent,
      ...status,
      verification: {
        status: status.lastExecution?.verification || 'not run',
        lastVerifiedAt: status.lastExecution?.verification === 'passed' ? status.lastExecution.at : null,
        note: 'Verification checks the produced text is present and the run did not fail. It is not fact-checking.',
      },
      blockers: status.available ? [BLOCKERS[0]] : BLOCKERS,
    };
  });
}

export function agentWorkspace(userId, slug) {
  const spec = getSpec(slug);
  if (!spec) return null;
  const modelConfigured = neon.isConfigured();
  const status = statusOf(spec.slug, userId, modelConfigured);
  const runs = all(
    'SELECT * FROM agent_runs WHERE user_id = ? AND agent_slug = ? ORDER BY created_at DESC LIMIT 20',
    userId, spec.slug
  ).map((row) => ({
    id: row.id,
    taskId: row.task_id,
    stepId: row.step_id,
    status: row.status,
    attempts: row.attempts,
    latencyMs: row.latency_ms,
    verification: row.verification,
    error: row.error,
    inputChars: row.input_chars,
    outputChars: row.output_chars,
    at: row.created_at,
  }));
  return {
    ...spec,
    ...status,
    verification: {
      status: status.lastExecution?.verification || 'not run',
      lastVerifiedAt: status.lastExecution?.verification === 'passed' ? status.lastExecution.at : null,
      note: 'Verification checks the produced text is present and the run did not fail. It is not fact-checking.',
    },
    blockers: status.available ? [BLOCKERS[0]] : BLOCKERS,
    runs,
    toolBoundary: {
      allowed: spec.tools,
      denied: ['browser', 'shell', 'filesystem', 'external_connector', 'payment', 'email_send', 'device_control'],
      note: 'An agent gains no tool because another agent has it. Tools are checked before every execution.',
    },
  };
}

export function catalogueSummary(userId = null) {
  const specs = listAgentSpecs(userId);
  const byStatus = specs.reduce((acc, agent) => {
    acc[agent.status] = (acc[agent.status] || 0) + 1;
    return acc;
  }, {});
  const prefixes = { 'AGT-01': 25, 'AGT-26': 35 };
  void prefixes;
  return {
    total: specs.length,
    core: 25,
    extensible: 35,
    idsUnique: new Set(specs.map((agent) => agent.id)).size === specs.length,
    slugsUnique: new Set(specs.map((agent) => agent.slug)).size === specs.length,
    byStatus,
    toolSurface: [...new Set(specs.flatMap((agent) => agent.tools))],
    note: 'AGT-01 to AGT-25 are core agents. AGT-26 to AGT-60 are extensible agents. All are registered; status reflects evidence for this account.',
  };
}
