// REGISTRY - the catalogue of agents and integrations.
//
// IMPORTANT honesty rule: being listed here means an agent is REGISTERED, not
// running. Nothing in this file claims a capability the system cannot perform.
//
// Four statuses only, for agents and integrations alike:
//   registered  - known to the system, has never produced anything
//   simulated   - output produced by the reasoning model, labelled as such
//   live        - a real external connection is configured and verified
//   unavailable - declared in the catalogue but cannot run here

import { all, run, now } from './db.mjs';
import * as neon from './neon.mjs';

export const AGENT_STATUSES = ['registered', 'simulated', 'live', 'unavailable'];
export const TASK_STATUSES = ['queued', 'running', 'needs_you', 'finished'];

// [slug, name, role, capability, mode]
// mode: "advisor" recommends; "doer" produces a draft artefact.
// Exported so the agent specification layer can enrich the same definitions
// instead of maintaining a second, divergent catalogue.
export const ROSTER = [
  // ---- CODING (12) ----
  ['buildwright', 'Buildwright', 'Project architect', 'Turns a request into a build plan, file list and order of work.', 'advisor'],
  ['codeweaver', 'Codeweaver', 'Application developer', 'Writes application code against an agreed plan and stack.', 'doer'],
  ['refactorer', 'Refactorer', 'Code restructurer', 'Reshapes existing code without changing its behaviour.', 'doer'],
  ['debugger', 'Debugger', 'Defect finder', 'Reads an error and a code path, states the likely cause, proposes the smallest fix.', 'doer'],
  ['testwright', 'Testwright', 'Test author', 'Writes test cases and says which ones it actually ran.', 'doer'],
  ['schemamind', 'Schemamind', 'Data modeller', 'Designs tables, keys and migrations from a description.', 'doer'],
  ['apibroker', 'API Broker', 'Interface designer', 'Defines endpoints, payloads and error shapes.', 'doer'],
  ['uiforge', 'UI Forge', 'Interface builder', 'Lays out screens, states and component structure.', 'doer'],
  ['deploywright', 'Deploywright', 'Release engineer', 'Prepares build and release steps. It does not deploy without approval.', 'doer'],
  ['linter', 'Linter', 'Static analyst', 'Reviews style, dead code and risky patterns.', 'advisor'],
  ['docsmith', 'Docsmith', 'Technical writer', 'Writes setup guides, references and inline docs.', 'doer'],
  ['reviewer', 'Reviewer', 'Code reviewer', 'Reads a change and lists concrete defects, most severe first.', 'advisor'],

  // ---- MARKETING (10) ----
  ['copywright', 'Copywright', 'Copywriter', 'Drafts headlines, landing copy and product descriptions.', 'doer'],
  ['campaigner', 'Campaigner', 'Campaign planner', 'Plans a campaign. Sending or spending always needs your approval.', 'doer'],
  ['seosage', 'SEO Sage', 'Search strategist', 'Proposes keyword clusters, page structure and internal links.', 'advisor'],
  ['brandvoice', 'Brand Voice', 'Voice guardian', 'Keeps wording consistent with an established brand tone.', 'advisor'],
  ['socialpilot', 'Social Pilot', 'Social planner', 'Writes a posting schedule and post drafts.', 'doer'],
  ['emailcraft', 'Emailcraft', 'Email writer', 'Writes sequences and single emails. It does not send them.', 'doer'],
  ['funnelist', 'Funnelist', 'Funnel designer', 'Maps stages, offers and conversion friction.', 'advisor'],
  ['adbuyer', 'Ad Buyer', 'Paid media planner', 'Proposes budgets and targeting. Spending needs approval.', 'advisor'],
  ['audiencer', 'Audiencer', 'Audience researcher', 'Describes segments, objections and messages for each.', 'advisor'],
  ['pressroom', 'Pressroom', 'PR writer', 'Drafts announcements, bios and FAQ responses.', 'doer'],

  // ---- RESEARCH (10) ----
  ['scout', 'Scout', 'Source finder', 'Searches for sources and reports what each one actually says.', 'doer'],
  ['analyst', 'Analyst', 'Data analyst', 'Turns numbers into findings, with the calculation shown.', 'doer'],
  ['factfinder', 'Factfinder', 'Verifier', 'Checks a claim against sources and marks it confirmed, contested or unknown.', 'advisor'],
  ['marketwatch', 'Marketwatch', 'Market researcher', 'Sizes a market and names the assumptions behind the number.', 'advisor'],
  ['patentscope', 'Patentscope', 'Prior-art researcher', 'Searches patent and technical literature for prior work.', 'advisor'],
  ['synthesis', 'Synthesis', 'Synthesiser', 'Merges several findings into one brief without dropping disagreements.', 'doer'],
  ['surveyor', 'Surveyor', 'Survey designer', 'Writes questions and an analysis plan.', 'doer'],
  ['competitor', 'Competitor', 'Competitive analyst', 'Compares products feature by feature and flags gaps.', 'advisor'],
  ['trendline', 'Trendline', 'Trend analyst', 'Separates a durable trend from a short spike.', 'advisor'],
  ['archivist', 'Archivist', 'Knowledge keeper', 'Files findings into memory with sources and dates.', 'doer'],

  // ---- CREATIVE (10) ----
  ['muse', 'Muse', 'Concept generator', 'Produces distinct directions rather than variations on one.', 'advisor'],
  ['storyteller', 'Storyteller', 'Narrative writer', 'Builds structure, beats and character for a story.', 'doer'],
  ['artdirector', 'Art Director', 'Visual direction', 'Describes composition, palette and type treatment.', 'advisor'],
  ['sonic', 'Sonic', 'Sound designer', 'Describes sound texture and audio branding in words.', 'advisor'],
  ['editor', 'Editor', 'Text editor', 'Cuts and tightens prose while keeping the author\'s meaning.', 'doer'],
  ['imaginer', 'Imaginer', 'Image prompter', 'Writes precise image prompts. It cannot render images itself.', 'advisor'],
  ['narrator', 'Narrator', 'Voice-over writer', 'Writes scripts timed for spoken delivery.', 'doer'],
  ['stylist', 'Stylist', 'Tone and style', 'Applies a house style consistently across a document.', 'doer'],
  ['composer', 'Composer', 'Music sketcher', 'Describes arrangement and harmony. It produces text, not audio.', 'advisor'],
  ['curator', 'Curator', 'Reference curator', 'Collects and orders references for a piece of work.', 'doer'],

  // ---- 3D MODELLING (7) ----
  // Every 3D agent produces text: specifications, node graphs and steps.
  // None of them can produce a mesh, rig or render on its own.
  ['sceneplanner', 'Scene Planner', 'Scene layout', 'Plans scene scale, camera and object placement as a specification.', 'advisor'],
  ['modeler', 'Modeler', 'Mesh specification', 'Describes topology, proportions and construction order for a mesh.', 'advisor'],
  ['rigger', 'Rigger', 'Rig specification', 'Describes bones, weights and control layout for a rig.', 'advisor'],
  ['texturer', 'Texturer', 'Material specification', 'Describes PBR channels, values and texture sources.', 'advisor'],
  ['animator', 'Animator', 'Animation planning', 'Describes keyframes, timing and cycles as a shot list.', 'advisor'],
  ['lighting', 'Lighting TD', 'Lighting plan', 'Specifies light types, intensity, colour temperature and mood.', 'advisor'],
  ['renderer', 'Renderer', 'Render settings', 'Specifies engine, samples, resolution and output format.', 'advisor'],

  // ---- BUSINESS (11) ----
  ['strategist', 'Strategist', 'Strategy', 'Frames the goal, the constraints and the trade-offs.', 'advisor'],
  ['operator', 'Operator', 'Operations', 'Turns a decision into an ordered checklist with owners.', 'doer'],
  ['financier', 'Financier', 'Finance', 'Builds a simple model and states every assumption in it.', 'doer'],
  ['legaleye', 'Legal Eye', 'Contract reading', 'Summarises obligations and flags clauses to take to a lawyer. Not legal advice.', 'advisor'],
  ['recruiter', 'Recruiter', 'Hiring', 'Writes role definitions, scorecards and interview questions.', 'doer'],
  ['negotiator', 'Negotiator', 'Negotiation prep', 'Prepares positions, trades and walk-away points.', 'advisor'],
  ['planner', 'Planner', 'Scheduling', 'Sequences work against dates and dependencies.', 'doer'],
  ['bookkeeper', 'Bookkeeper', 'Bookkeeping', 'Categorises transactions and reconciles a ledger description.', 'doer'],
  ['crmkeeper', 'CRM Keeper', 'Relationship tracking', 'Keeps contact notes and next actions in order.', 'doer'],
  ['riskwatch', 'Riskwatch', 'Risk review', 'Lists what could fail, how likely, and what to watch.', 'advisor'],
  ['chiefofstaff', 'Chief of Staff', 'Coordination', 'Combines the other agents\' output into one answer for you.', 'advisor'],
];

// [slug, name, category, description]
const INTEGRATIONS = [
  ['google-drive', 'Google Drive', 'Storage', 'Read and write files in your Drive. This is where memory is meant to live.'],
  ['gmail', 'Gmail', 'Communication', 'Read and send mail. Sending needs your approval.'],
  ['google-calendar', 'Google Calendar', 'Productivity', 'Read and create events.'],
  ['google-docs', 'Google Docs', 'Productivity', 'Create and edit documents.'],
  ['google-sheets', 'Google Sheets', 'Productivity', 'Read and write spreadsheets.'],
  ['github', 'GitHub', 'Development', 'Read repositories, commit files, open pull requests.'],
  ['gitlab', 'GitLab', 'Development', 'Repositories, merge requests and pipelines.'],
  ['slack', 'Slack', 'Communication', 'Read channels and post messages.'],
  ['discord', 'Discord', 'Communication', 'Read servers and post messages.'],
  ['notion', 'Notion', 'Productivity', 'Read and write pages and databases.'],
  ['linear', 'Linear', 'Development', 'Create and update issues.'],
  ['jira', 'Jira', 'Development', 'Issues, sprints and boards.'],
  ['trello', 'Trello', 'Productivity', 'Boards, lists and cards.'],
  ['asana', 'Asana', 'Productivity', 'Projects and tasks.'],
  ['figma', 'Figma', 'Design', 'Read design files and export assets.'],
  ['dropbox', 'Dropbox', 'Storage', 'Files and folders.'],
  ['box', 'Box', 'Storage', 'Enterprise file storage.'],
  ['onedrive', 'OneDrive', 'Storage', 'Microsoft file storage.'],
  ['zoom', 'Zoom', 'Communication', 'Create and read meetings.'],
  ['teams', 'Microsoft Teams', 'Communication', 'Channels and messages.'],
  ['stripe', 'Stripe', 'Payments', 'Read balances and payments. Charging needs approval.'],
  ['paypal', 'PayPal', 'Payments', 'Invoices and transactions.'],
  ['shopify', 'Shopify', 'Commerce', 'Products, orders and inventory.'],
  ['hubspot', 'HubSpot', 'CRM', 'Contacts, deals and pipelines.'],
  ['salesforce', 'Salesforce', 'CRM', 'Accounts, opportunities and reports.'],
  ['mailchimp', 'Mailchimp', 'Marketing', 'Audiences and campaigns.'],
  ['sendgrid', 'SendGrid', 'Marketing', 'Transactional and marketing email.'],
  ['twilio', 'Twilio', 'Communication', 'SMS and voice.'],
  ['openai', 'OpenAI', 'AI', 'An alternative reasoning model.'],
  ['anthropic', 'Anthropic', 'AI', 'An alternative reasoning model.'],
  ['gemini', 'Google Gemini', 'AI', 'The reasoning model behind NEON.'],
  ['aws-s3', 'AWS S3', 'Storage', 'Object storage buckets.'],
  ['cloudflare', 'Cloudflare', 'Infrastructure', 'DNS, workers and hosting.'],
  ['vercel', 'Vercel', 'Infrastructure', 'Deployments and domains.'],
  ['netlify', 'Netlify', 'Infrastructure', 'Sites and build hooks.'],
  ['supabase', 'Supabase', 'Database', 'Postgres, auth and storage.'],
  ['postgres', 'PostgreSQL', 'Database', 'A connected relational database.'],
  ['redis', 'Redis', 'Database', 'Key-value and queue storage.'],
  ['youtube', 'YouTube', 'Media', 'Channel and video data.'],
  ['x-twitter', 'X (Twitter)', 'Social', 'Read and post. Posting needs approval.'],
];

function levelFromColumn() {
  return process.env.ULTRON_MODEL || 'gemini-2.5-flash';
}

export function seedRegistry() {
  const at = now();
  for (const [slug, name, role, capability, mode] of ROSTER) {
    run(
      `INSERT INTO agents (slug, name, division, role, capability, mode, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         name = excluded.name,
         division = excluded.division,
         role = excluded.role,
         capability = excluded.capability,
         mode = excluded.mode,
         status = CASE WHEN agents.status = 'registered' THEN excluded.status ELSE agents.status END`,
      slug, name, divisionOf(slug), role, capability, mode, 'registered', at
    );
  }

  for (const [slug, name, category, description] of INTEGRATIONS) {
    // The reasoning model is the only integration that can honestly be live,
    // and only when a key is actually configured.
    const live = slug === 'gemini' && neon.isConfigured();
    run(
      `INSERT INTO integrations (slug, name, category, description, status, account, connected_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         name = excluded.name,
         category = excluded.category,
         description = excluded.description,
         status = CASE
           WHEN integrations.status = 'connected' THEN integrations.status
           WHEN excluded.status = 'live' THEN 'live'
           ELSE integrations.status
         END,
         updated_at = excluded.updated_at`,
      slug, name, category, description,
      live ? 'live' : 'registered',
      live ? `server-side key (environment or VAULT) · ${levelFromColumn()}` : null,
      live ? at : null,
      at
    );
  }
}

const DIVISIONS = {
  coding: ['buildwright', 'codeweaver', 'refactorer', 'debugger', 'testwright', 'schemamind', 'apibroker', 'uiforge', 'deploywright', 'linter', 'docsmith', 'reviewer'],
  marketing: ['copywright', 'campaigner', 'seosage', 'brandvoice', 'socialpilot', 'emailcraft', 'funnelist', 'adbuyer', 'audiencer', 'pressroom'],
  research: ['scout', 'analyst', 'factfinder', 'marketwatch', 'patentscope', 'synthesis', 'surveyor', 'competitor', 'trendline', 'archivist'],
  creative: ['muse', 'storyteller', 'artdirector', 'sonic', 'editor', 'imaginer', 'narrator', 'stylist', 'composer', 'curator'],
  '3d': ['sceneplanner', 'modeler', 'rigger', 'texturer', 'animator', 'lighting', 'renderer'],
  business: ['strategist', 'operator', 'financier', 'legaleye', 'recruiter', 'negotiator', 'planner', 'bookkeeper', 'crmkeeper', 'riskwatch', 'chiefofstaff'],
};

const DIVISION_LABELS = {
  coding: 'Coding',
  marketing: 'Marketing',
  research: 'Research',
  creative: 'Creative',
  '3d': '3D Modelling',
  business: 'Business',
};

function divisionOf(slug) {
  for (const [division, slugs] of Object.entries(DIVISIONS)) {
    if (slugs.includes(slug)) return division;
  }
  return 'business';
}

export function divisionLabel(division) {
  return DIVISION_LABELS[division] || division;
}

export function listAgents() {
  const agents = all('SELECT * FROM agents ORDER BY division, name');
  return agents.map((agent) => ({
    ...agent,
    divisionLabel: divisionLabel(agent.division),
    // A doer can produce a draft; an advisor only recommends.
    canProduce: agent.mode === 'doer',
  }));
}

export function getAgent(slug) {
  return all('SELECT * FROM agents WHERE slug = ?', slug)[0] || null;
}

export function listIntegrations() {
  return all('SELECT * FROM integrations ORDER BY category, name');
}

export function touchAgent(slug, status) {
  if (!AGENT_STATUSES.includes(status)) return;
  run('UPDATE agents SET status = ? WHERE slug = ?', status, slug);
}

// The model backs every simulated agent, so it decides whether "simulated" is
// achievable at all.
export function agentCanRun() {
  return neon.isConfigured();
}

export const counts = {
  agents: () => ROSTER.length,
  agentsByDivision: () => {
    const rows = all('SELECT division, COUNT(*) AS n FROM agents GROUP BY division');
    return rows.reduce((acc, row) => ({ ...acc, [row.division]: row.n }), {});
  },
  integrations: () => INTEGRATIONS.length,
};
