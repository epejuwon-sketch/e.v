// JARVIS - conversational command interface over ULTRON.
//
// JARVIS and ULTRON run in the same process in this build, so the "connection"
// is the authenticated in-process boundary between the signed-in user and the
// ULTRON services. This module does not pretend to reach a remote ULTRON
// instance, and it never reports a module or agent as operational unless the
// underlying capability is actually available (for agents, that means a
// configured reasoning model, because every agent is simulated through NEON).

import * as neon from './neon.mjs';
import * as argon from './argon.mjs';
import * as registry from './registry.mjs';
import * as agentspec from './agentspec.mjs';

export const ULTRON_MODULES = [
  { name: 'NEON', role: 'Reasoning model (Gemini)', availableWhen: () => neon.isConfigured() },
  { name: 'ARGON', role: 'Task orchestration', availableWhen: () => true },
  { name: 'AEGIS', role: 'Security control plane', availableWhen: () => true },
  { name: 'VAULT', role: 'Secret storage', availableWhen: () => true },
  { name: 'SENTINEL', role: 'Passkeys', availableWhen: () => true },
  { name: 'MEMORY', role: 'Scoped memory', availableWhen: () => true },
  { name: 'CONVERSATIONS', role: 'Conversation continuity', availableWhen: () => true },
  { name: 'JOBS', role: 'Background queue', availableWhen: () => true },
  { name: 'HEALTH', role: 'Liveness/readiness', availableWhen: () => true },
  { name: 'PRAYER', role: 'Prayer times (Aladhan)', availableWhen: () => true },
  { name: 'MARKET', role: 'Market data (Finnhub/CoinGecko)', availableWhen: () => true },
  { name: 'NEWS', role: 'News feeds', availableWhen: () => true },
  { name: 'WELLBEING', role: 'Wellbeing entries', availableWhen: () => true },
  { name: 'FINANCE', role: 'Manual finance records', availableWhen: () => true },
  { name: 'SHOPPING', role: 'Shopping research lists', availableWhen: () => true },
  { name: 'DEVICES', role: 'ORBIT device registry', availableWhen: () => true },
  { name: 'SEARCH', role: 'Universal search', availableWhen: () => true },
  { name: 'BRIEFING', role: 'Morning briefing', availableWhen: () => true },
  { name: 'REGISTRY', role: 'Agent/integration catalogue', availableWhen: () => true },
  { name: 'PAGES', role: 'Approved page slots', availableWhen: () => true },
  { name: 'AUDIT', role: 'Audit trail', availableWhen: () => true },
];

export function connectionStatus(userId) {
  const agents = registry.listAgents();
  const tasks = argon.listTasks(userId, 200);
  const active = tasks.filter((t) => t.status === 'queued' || t.status === 'running' || t.status === 'needs_you');
  const failed = tasks.filter((t) => t.outcome === 'failed' || t.outcome === 'blocked');
  return {
    connected: true,
    transport: 'in-process',
    authenticated: true,
    userId,
    apiAvailable: true,
    lastVerified: new Date().toISOString(),
    modelConfigured: neon.isConfigured(),
    model: neon.describeModel(),
    modules: ULTRON_MODULES.map((m) => ({
      name: m.name,
      role: m.role,
      available: Boolean(m.availableWhen()),
    })),
    agents: {
      total: agents.length,
      operational: neon.isConfigured() ? agents.length : 0,
      note: neon.isConfigured()
        ? 'Agents are simulated through the reasoning model; every registered agent can run.'
        : 'No reasoning model key is configured, so agent execution is blocked. Tasks still plan via the fallback playbook but steps cannot produce model output.',
    },
    activeTasks: active.map((t) => ({ id: t.id, title: t.title, status: t.status, executionState: t.executionState })),
    failedRequests: failed.length,
    errors: failed.slice(0, 10).map((t) => ({ taskId: t.id, title: t.title, outcome: t.outcome })),
    note: 'JARVIS reaches ULTRON through the same authenticated server. No remote instance or extra credentials are involved in this build.',
  };
}

export function discoverAgents() {
  const specs = agentspec.listAgentSpecs();
  const bySlug = new Map(specs.map((s) => [s.slug, s]));
  return registry.listAgents().map((agent) => {
    const spec = bySlug.get(agent.slug) || {};
    return {
      id: agent.slug,
      slug: agent.slug,
      name: agent.name,
      division: agent.division,
      divisionLabel: agent.divisionLabel,
      role: agent.role,
      capability: agent.capability,
      mode: agent.mode,
      status: agent.status,
      description: agent.capability,
      available: neon.isConfigured() ? 'available' : 'blocked',
      operational: neon.isConfigured(),
      tools: spec.tools || [],
      permissions: spec.permissions || [],
      executionEndpoint: `/api/agents/${agent.slug}/tasks`,
      requiredPermissions: spec.permissions || [],
      currentAvailability: neon.isConfigured() ? 'available' : 'blocked (no model key)',
    };
  });
}

export async function routeCommand(userId, command, { agentSlug = null } = {}) {
  const text = String(command || '').trim();
  if (!text) throw Object.assign(new Error('A command is required.'), { status: 400, code: 'MISSING_COMMAND' });

  // Resolve intent: does the user name a specific agent?
  const resolvedAgent = agentSlug || null;
  const task = await argon.createTask({ userId, prompt: text, agentSlug: resolvedAgent });

  return {
    requestId: task.id,
    state: 'REQUEST_RECEIVED',
    taskId: task.id,
    title: task.title,
    assignedAgent: task.agentSlug || null,
    executionState: task.executionState,
    status: task.status,
    stepsTotal: task.stepsTotal,
    note: 'Task created in ULTRON. Follow /api/tasks/:id or its event stream for progress. External publishing, spending and sending remain approval-gated.',
  };
}

export function selectAgent(command) {
  const text = String(command || '').toLowerCase();
  // Lightweight capability-based selection over the playbook keywords.
  if (/\b(marketing|launch|campaign|ad|brand|copy|social|email|audience|seo)\b/.test(text)) {
    return { division: 'marketing', agent: 'campaigner' };
  }
  if (/\b(research|find|compare|competitor|source|study|trend)\b/.test(text)) {
    return { division: 'research', agent: 'scout' };
  }
  if (/\b(code|bug|build|deploy|frontend|backend|database|api)\b/.test(text)) {
    return { division: 'coding', agent: 'buildwright' };
  }
  if (/\b(money|invoice|budget|finance|tax|revenue|profit)\b/.test(text)) {
    return { division: 'business', agent: 'financier' };
  }
  if (/\b(3d|model|mesh|rig|render|texture)\b/.test(text)) {
    return { division: '3d', agent: 'sceneplanner' };
  }
  return { division: null, agent: null };
}
