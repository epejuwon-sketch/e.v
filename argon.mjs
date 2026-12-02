// ARGON - the orchestration, execution-coordination and verification engine.
//
// Responsibilities kept deliberately separate:
//   NEON    asks the model, keeps conversation context and memory.
//   ARGON   builds the plan's dependency graph, schedules it, records state,
//           enforces approvals, retries what is safe to retry, and verifies.
//   AEGIS   decides which effects need a human yes, and records security events.
//   Agents  produce text for one scoped step; they get no tools of their own.
//
// Execution lifecycle (every transition is written as an event):
//   IDLE → UNDERSTANDING → PLANNING → EXECUTING → VERIFYING → COMPLETED
//   plus AWAITING_APPROVAL, BLOCKED, FAILED, CANCELLED.
//
// Completion is not reported until verification passes. A step with a publish,
// spend, delete or send effect stops at an approval gate first, always.

import { EventEmitter } from 'node:events';
import { all, get, run, id, now } from './db.mjs';
import { needsApproval, cleanText, redact, recordSecurityEvent } from './aegis.mjs';
import * as neon from './neon.mjs';
import { getAgent } from './registry.mjs';
import { marketSnapshot } from './market.mjs';

// Agents that reason about markets may read the live market snapshot when a price
// source is configured. The numbers are passed through verbatim, with the provider's
// timestamp, and the agent is told to use nothing else. No connector means no block.
const LIVE_MARKET_AGENTS = new Set(['marketwatch', 'financier', 'analyst']);

async function liveMarketBlock(agentSlug) {
  if (!LIVE_MARKET_AGENTS.has(String(agentSlug || ''))) return '';
  try {
    const snapshot = await marketSnapshot([]);
    if (!snapshot?.connected || !snapshot.quotes?.length) return '';
    const lines = snapshot.quotes.map((quote) => {
      const range = quote.history?.length
        ? ` · 24h range ${Math.min(...quote.history.map((p) => p.price)).toFixed(2)}–${Math.max(...quote.history.map((p) => p.price)).toFixed(2)}`
        : '';
      return `${quote.symbol}: ${quote.price} ${quote.currency || ''} as of ${quote.asOf}${range}`;
    });
    return `\n\nLive market data supplied by ${snapshot.provider} (verbatim, read ${snapshot.asOf}):\n${lines.join('\n')}\n`
      + `Use these figures only for prices, quote them with their timestamps, and say plainly when a figure is not in this list. `
      + `You have no order capability and no portfolio data unless it is stated here.`;
  } catch {
    return '';
  }
}

export const bus = new EventEmitter();
bus.setMaxListeners(200);

export const EXECUTION_STATES = [
  'IDLE', 'UNDERSTANDING', 'PLANNING', 'EXECUTING', 'VERIFYING', 'COMPLETED',
  'AWAITING_APPROVAL', 'BLOCKED', 'FAILED', 'CANCELLED',
];

const CONCURRENCY = Math.max(1, Math.min(Number(process.env.ULTRON_ARGON_CONCURRENCY) || 2, 4));
const RETRYABLE_CODES = new Set(['RATE_LIMITED', 'MODEL_UNREACHABLE', 'MODEL_TIMEOUT']);

// approvalId -> resolve(decision)
const approvalWaits = new Map();
// taskId -> true while running
const running = new Set();
// taskId -> true when cancellation was requested
const cancelled = new Set();

const PLAN_SYSTEM = `You are ARGON, the planning core of ULTRON OS, a personal AI operating system.
Break the user's request into 2 to 6 concrete steps, each run by one specialist agent.
The available agents are listed below as slug | name | role | capability.

Return ONLY a JSON object, no prose and no markdown fences, shaped exactly like:
{"title":"short task title","steps":[{"agent":"slug","title":"what this step does","kind":"reason|generate|deliver","effect":"read|write|publish|spend|delete|send","detail":"instruction for the agent","dependsOn":[]}]}

dependsOn lists the step numbers (1-based) whose output this step needs. Use [] when a
step can start immediately. Steps with no dependency on each other may run in parallel.
Never create a cycle, and never depend on a later step.

Effects: "publish", "spend", "delete" and "send" mean a real external action and will
require the user's approval, so use them only when the request truly needs one.
"read" and "write" are drafts and need no approval. Never invent an agent slug.`;

// Deterministic fallback planning, used when no model is configured. It can plan,
// but the steps it plans will be blocked until a model exists.
// [agent, title, kind, effect, detail, dependsOn]
const PLAYBOOKS = [
  {
    test: /\b(code|coding|app|website|site|api|server|bug|build|deploy|frontend|backend|database)\b/i,
    title: 'Engineering task',
    steps: [
      ['buildwright', 'Frame the build', 'reason', 'read', 'Restate the request as a plan: goal, constraints, what done looks like.', []],
      ['codeweaver', 'Produce the implementation', 'generate', 'write', 'Write the code or the exact change, with file paths.', [1]],
      ['reviewer', 'Review for defects', 'reason', 'read', 'List concrete defects, most severe first, and the smallest fix for each.', [2]],
      ['testwright', 'Write tests for the change', 'generate', 'write', 'Write the tests that would catch those defects, and say what was not run.', [2]],
    ],
  },
  {
    test: /\b(marketing|launch|campaign|ad|brand|copy|social|email|audience|seo)\b/i,
    title: 'Marketing task',
    steps: [
      ['strategist', 'Set the angle', 'reason', 'read', 'Name the audience, the promise and the one message to land.', []],
      ['copywright', 'Draft the copy', 'generate', 'write', 'Write the copy, ready to review.', [1]],
      ['campaigner', 'Plan the campaign', 'generate', 'publish', 'Lay out channels, timing and the exact publish action.', [1]],
    ],
  },
  {
    test: /\b(research|find|compare|market|competitor|source|study|data|survey|trend)\b/i,
    title: 'Research task',
    steps: [
      ['scout', 'Gather the material', 'generate', 'read', 'List what is known, what is assumed, and what still needs a source.', []],
      ['analyst', 'Analyse', 'reason', 'read', 'Turn the material into findings and show the reasoning.', [1]],
      ['factfinder', 'Check the claims', 'reason', 'read', 'Mark each claim confirmed, contested or unknown, with the evidence supplied.', [1]],
      ['synthesis', 'Write the brief', 'generate', 'write', 'Produce one brief that keeps disagreements visible.', [2, 3]],
    ],
  },
  {
    test: /\b(3d|model|mesh|rig|render|texture|animation|blender|scene)\b/i,
    title: '3D specification',
    steps: [
      ['sceneplanner', 'Plan the scene', 'reason', 'read', 'Describe scale, camera and object placement.', []],
      ['modeler', 'Specify the mesh', 'generate', 'write', 'Describe topology, proportions and construction order.', [1]],
      ['lighting', 'Light it', 'generate', 'write', 'Specify lights, intensity and colour temperature.', [1]],
      ['renderer', 'Render settings', 'generate', 'write', 'Specify engine, samples, resolution and output format.', [2, 3]],
    ],
  },
  {
    test: /\b(money|invoice|budget|price|cost|finance|tax|revenue|profit)\b/i,
    title: 'Finance task',
    steps: [
      ['financier', 'Build the model', 'reason', 'read', 'State every assumption and the arithmetic behind each number.', []],
      ['bookkeeper', 'Record it', 'generate', 'write', 'Produce the ledger entries or the reconciliation.', [1]],
    ],
  },
];

function fallbackPlan(prompt, agentSlug) {
  if (agentSlug) {
    const agent = getAgent(agentSlug);
    if (agent) {
      return {
        title: prompt.slice(0, 80),
        steps: [{
          agent: agent.slug,
          title: `${agent.name}: ${agent.role}`,
          kind: agent.mode === 'doer' ? 'generate' : 'reason',
          effect: 'write',
          detail: `${agent.capability}\n\nRequest: ${prompt}`,
          dependsOn: [],
        }],
      };
    }
  }
  const playbook = PLAYBOOKS.find((entry) => entry.test.test(prompt));
  if (playbook) {
    return {
      title: playbook.title,
      steps: playbook.steps.map(([agent, title, kind, effect, detail, dependsOn]) => ({
        agent, title, kind, effect, detail: `${detail}\n\nRequest: ${prompt}`, dependsOn,
      })),
    };
  }
  return {
    title: prompt.slice(0, 80) || 'Task',
    steps: [
      ['scout', 'Restate and scope', 'reason', 'read', 'Work out what is actually being asked and what is missing.', []],
      ['synthesis', 'Answer', 'generate', 'write', 'Answer the request directly, clearly, and say what you are unsure about.', [1]],
      ['chiefofstaff', 'Summarise for the owner', 'deliver', 'write', 'Summarise the result in a few lines a busy person can read.', [2]],
    ].map(([agent, title, kind, effect, detail, dependsOn]) => ({
      agent, title, kind, effect, detail: `${detail}\n\nRequest: ${prompt}`, dependsOn,
    })),
  };
}

async function llmPlan(prompt, agentSlug) {
  const roster = all('SELECT slug, name, role, capability FROM agents ORDER BY division, name')
    .map((a) => `${a.slug} | ${a.name} | ${a.role} | ${a.capability}`)
    .join('\n');

  const { json } = await neon.completeJson({
    system: `${PLAN_SYSTEM}\n\nAGENTS:\n${roster}`,
    prompt: agentSlug
      ? `Prefer the agent "${agentSlug}".\n\nRequest: ${prompt}`
      : `Request: ${prompt}`,
    temperature: 0.3,
    maxOutputTokens: 1600,
  });

  if (!json || !Array.isArray(json.steps) || json.steps.length === 0) {
    throw new neon.ModelError('BAD_PLAN', 'The planner did not return a usable plan.', 502);
  }

  const steps = json.steps.slice(0, 6).map((step, index) => {
    const agent = getAgent(String(step.agent || '').trim());
    if (!agent) return null;
    const effect = String(step.effect || 'read').toLowerCase();
    const seq = index + 1;
    const dependsOn = (Array.isArray(step.dependsOn) ? step.dependsOn : [])
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value >= 1 && value < seq);
    return {
      agent: agent.slug,
      title: String(step.title || agent.role).slice(0, 160),
      kind: ['reason', 'generate', 'deliver'].includes(step.kind) ? step.kind : 'generate',
      effect: ['read', 'write', 'publish', 'spend', 'delete', 'send'].includes(effect) ? effect : 'read',
      detail: String(step.detail || agent.capability).slice(0, 4000),
      dependsOn: [...new Set(dependsOn)],
    };
  }).filter(Boolean);

  if (steps.length === 0) {
    throw new neon.ModelError('BAD_PLAN', 'The planner named no known agent.', 502);
  }

  return { title: String(json.title || prompt.slice(0, 80)).slice(0, 160), steps };
}

// A dependency graph is only usable if every edge points backwards to a step that
// exists. That also makes a cycle impossible, so no separate cycle walk is needed.
function validateGraph(steps) {
  const count = steps.length;
  return steps.map((step, index) => {
    const seq = index + 1;
    // Only earlier steps are allowed; a forward edge would be a cycle or a wait.
    const deps = [...new Set(
      (step.dependsOn || [])
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value >= 1 && value <= count && value !== seq)
        .filter((value) => value < seq)
    )].sort((a, b) => a - b);
    return { ...step, seq, dependsOn: deps };
  });
}

export function parseDependencies(row) {
  if (!row?.depends_on) return [];
  try {
    const parsed = JSON.parse(row.depends_on);
    return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- events

function nextSeq(taskId) {
  const row = get('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM task_events WHERE task_id = ?', taskId);
  return Number(row?.next) || 1;
}

function emit(taskId, type, payload = {}) {
  const event = {
    id: id('evt'),
    taskId,
    seq: nextSeq(taskId),
    type,
    payload,
    at: now(),
  };
  run(
    `INSERT INTO task_events (id, task_id, seq, type, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    event.id, taskId, event.seq, type, JSON.stringify(payload).slice(0, 20000), event.at
  );
  bus.emit(`task:${taskId}`, event);
  return event;
}

export function eventsSince(taskId, after = 0) {
  return all(
    'SELECT * FROM task_events WHERE task_id = ? AND seq > ? ORDER BY seq ASC',
    taskId, Number(after) || 0
  ).map((row) => ({
    id: row.id,
    taskId: row.task_id,
    seq: row.seq,
    type: row.type,
    payload: safeParse(row.payload),
    at: row.created_at,
  }));
}

function safeParse(text) {
  try { return JSON.parse(text); } catch { return {}; }
}

function setExecutionState(taskId, next, extra = {}) {
  const row = get('SELECT execution_state FROM tasks WHERE id = ?', taskId);
  const from = row?.execution_state || 'IDLE';
  if (from === next && !extra.force) return from;
  run('UPDATE tasks SET execution_state = ?, updated_at = ? WHERE id = ?', next, now(), taskId);
  emit(taskId, 'state', { from, to: next, ...extra });
  return next;
}

// ---------------------------------------------------------------- task shape

export function taskView(taskId) {
  const task = get('SELECT * FROM tasks WHERE id = ?', taskId);
  if (!task) return null;
  const steps = all('SELECT * FROM task_steps WHERE task_id = ? ORDER BY seq', taskId);
  const approval = get(
    "SELECT * FROM approvals WHERE task_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
    taskId
  );
  return {
    id: task.id,
    title: task.title,
    prompt: task.prompt,
    status: task.status,
    outcome: task.outcome,
    agentSlug: task.agent_slug,
    result: task.result,
    error: task.error,
    executionState: task.execution_state || 'IDLE',
    verification: safeParse(task.verification_json || 'null'),
    report: safeParse(task.report_json || 'null'),
    createdAt: task.created_at,
    updatedAt: task.updated_at,
    cancelledAt: task.cancelled_at,
    steps: steps.map((step) => ({
      id: step.id,
      seq: step.seq,
      agentSlug: step.agent_slug,
      agentName: step.agent_name,
      title: step.title,
      kind: step.kind,
      effect: step.effect,
      detail: step.detail,
      status: step.status,
      output: step.output,
      error: step.error,
      dependsOn: parseDependencies(step),
      attempts: step.attempts,
      maxAttempts: step.max_attempts,
      verification: step.verification,
      startedAt: step.started_at,
      finishedAt: step.finished_at,
      latencyMs: step.started_ms && step.finished_ms ? step.finished_ms - step.started_ms : null,
    })),
    approval: approval ? approvalView(approval) : null,
  };
}

function approvalView(row) {
  return {
    id: row.id,
    taskId: row.task_id,
    stepId: row.step_id,
    action: row.action,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at,
  };
}

export function listTasks(userId, limit = 50) {
  return all(
    'SELECT * FROM tasks WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
    userId, Math.min(Math.max(Number(limit) || 50, 1), 200)
  ).map((task) => {
    const stepCount = get(
      'SELECT COUNT(*) AS total, SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) AS done FROM task_steps WHERE task_id = ?',
      'done', task.id
    );
    return {
      id: task.id,
      title: task.title,
      status: task.status,
      outcome: task.outcome,
      executionState: task.execution_state || 'IDLE',
      agentSlug: task.agent_slug,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
      stepsDone: Number(stepCount?.done) || 0,
      stepsTotal: Number(stepCount?.total) || 0,
    };
  });
}

// ---------------------------------------------------------------- create + run

export async function createTask({ userId, prompt, agentSlug = null }) {
  const text = String(prompt || '').trim();
  if (!text) throw Object.assign(new Error('A request is required.'), { status: 400 });

  const taskId = id('task');
  const at = now();
  run(
    `INSERT INTO tasks (id, user_id, title, prompt, agent_slug, status, outcome, execution_state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 'UNDERSTANDING', ?, ?)`,
    taskId, userId, text.slice(0, 80), text.slice(0, 4000), agentSlug, 'queued', at, at
  );
  emit(taskId, 'queued', { prompt: text.slice(0, 400) });
  emit(taskId, 'state', { from: 'IDLE', to: 'UNDERSTANDING' });

  setExecutionState(taskId, 'PLANNING');

  let plan;
  let plannedBy = 'fallback';
  let planError = null;
  try {
    if (neon.isConfigured()) {
      plan = await llmPlan(text, agentSlug);
      plannedBy = 'model';
    } else {
      plan = fallbackPlan(text, agentSlug);
    }
  } catch (err) {
    plan = fallbackPlan(text, agentSlug);
    planError = redact(err.message);
    emit(taskId, 'plan_failed', { message: planError });
  }

  const validSteps = validateGraph(
    plan.steps.filter((step) => step && typeof step.agent === 'string' && step.agent)
  );
  if (validSteps.length === 0) {
    run("UPDATE tasks SET execution_state = 'FAILED', outcome = 'failed', error = ?, updated_at = ? WHERE id = ?",
      'The planner produced no usable steps.', now(), taskId);
    emit(taskId, 'state', { from: 'PLANNING', to: 'FAILED' });
    throw Object.assign(new Error('The planner produced no usable steps.'), { status: 502 });
  }

  validSteps.forEach((step, index) => {
    const agent = getAgent(step.agent);
    run(
      `INSERT INTO task_steps
        (id, task_id, seq, agent_slug, agent_name, title, kind, effect, detail, status, depends_on, max_attempts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 3)`,
      id('step'), taskId, index + 1, step.agent, agent?.name || step.agent,
      cleanText(step.title, 160), step.kind, step.effect, cleanText(step.detail, 4000),
      JSON.stringify(step.dependsOn)
    );
  });

  run(
    'UPDATE tasks SET title = ?, plan_json = ?, updated_at = ? WHERE id = ?',
    plan.title, JSON.stringify({ plannedBy, steps: validSteps.length, graph: validSteps.map((s) => s.dependsOn) }), now(), taskId
  );

  emit(taskId, 'planned', {
    plannedBy,
    title: plan.title,
    planError,
    steps: validSteps.map((s, i) => ({
      seq: i + 1,
      agent: s.agent,
      agentName: getAgent(s.agent)?.name || s.agent,
      title: s.title,
      effect: s.effect,
      dependsOn: s.dependsOn,
    })),
  });

  // Fire and forget: the HTTP caller already has a task id to follow.
  runTask(taskId).catch((err) => {
    failTask(taskId, err);
  });

  return taskView(taskId);
}

async function setStatus(taskId, status) {
  run('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?', status, now(), taskId);
  emit(taskId, 'status', { status });
}

async function executeOne(taskId, step) {
  const timeoutMs = Number(step.timeout_ms) || Number(process.env.ULTRON_ARGON_STEP_TIMEOUT_MS) || 90_000;
  const maxAttempts = Math.max(1, Math.min(Number(step.max_attempts) || 3, 5));
  const startedMs = Date.now();

  run(
    "UPDATE task_steps SET status = 'running', started_at = ?, started_ms = ?, attempts = 0 WHERE id = ?",
    now(), startedMs, step.id
  );
  emit(taskId, 'step_started', {
    stepId: step.id, seq: step.seq, agent: step.agent_slug, agentName: step.agent_name,
    title: step.title, effect: step.effect, dependsOn: parseDependencies(step),
  });

  let lastError = null;
  let verification = 'not run';
  let output = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (cancelled.has(taskId)) break;
    run('UPDATE task_steps SET attempts = ? WHERE id = ?', attempt, step.id);
    try {
      output = await executeStep({ taskId, step, timeoutMs });
      if (!output || !String(output).trim()) throw new Error('The agent returned no text.');
      verification = 'passed';
      break;
    } catch (err) {
      lastError = err;
      const code = err?.code || null;
      const retryable = RETRYABLE_CODES.has(code);
      emit(taskId, 'step_attempt_failed', {
        stepId: step.id, seq: step.seq, attempt, code, message: redact(err?.message || 'unknown error'),
        willRetry: retryable && attempt < maxAttempts,
      });
      if (!retryable || attempt >= maxAttempts) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(400 * attempt, 1600)));
    }
  }

  const finishedMs = Date.now();
  const latencyMs = finishedMs - startedMs;

  if (output) {
    run(
      `UPDATE task_steps SET status = 'done', output = ?, verification = 'passed', verified_at = ?,
        finished_at = ?, finished_ms = ?, error = NULL WHERE id = ?`,
      output, now(), now(), finishedMs, step.id
    );
    recordAgentRun({
      taskId, userId: get('SELECT user_id FROM tasks WHERE id = ?', taskId)?.user_id,
      step, status: 'done', verification: 'passed', latencyMs,
      attempts: Number(get('SELECT attempts FROM task_steps WHERE id = ?', step.id)?.attempts) || 1,
      inputChars: String(step.detail || '').length, outputChars: output.length,
    });
    emit(taskId, 'step_done', {
      stepId: step.id, seq: step.seq, agent: step.agent_slug, agentName: step.agent_name,
      chars: output.length, output, attempts: Number(get('SELECT attempts FROM task_steps WHERE id = ?', step.id)?.attempts) || 1,
      latencyMs, verified: true,
    });
    return;
  }

  const blocked = lastError?.code === 'NOT_CONFIGURED' || lastError?.code === 'BAD_PLAN';
  const status = blocked ? 'blocked' : 'failed';
  const message = redact(lastError?.message || 'The step did not produce a result.');
  run(
    'UPDATE task_steps SET status = ?, error = ?, verification = ?, finished_at = ?, finished_ms = ? WHERE id = ?',
    status, message, 'failed', now(), finishedMs, step.id
  );
  recordAgentRun({
    taskId, userId: get('SELECT user_id FROM tasks WHERE id = ?', taskId)?.user_id,
    step, status: blocked ? 'blocked' : 'failed', verification: 'failed', latencyMs,
    attempts: Number(get('SELECT attempts FROM task_steps WHERE id = ?', step.id)?.attempts) || 1,
    inputChars: String(step.detail || '').length, outputChars: 0, error: message,
  });
  emit(taskId, blocked ? 'step_blocked' : 'step_failed', {
    stepId: step.id, seq: step.seq, message, code: lastError?.code || null,
  });
}

function recordAgentRun({ taskId, userId, step, status, verification, latencyMs, attempts, inputChars, outputChars, error = null }) {
  if (!userId) return;
  try {
    run(
      `INSERT INTO agent_runs
        (id, user_id, agent_slug, task_id, step_id, input_chars, output_chars, latency_ms, attempts, status, verification, error, created_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id('run'), userId, step.agent_slug, taskId, step.id, inputChars, outputChars, latencyMs, attempts,
      status, verification, error ? String(error).slice(0, 1000) : null, now(), now()
    );
  } catch {
    // Execution history must never break the execution it is recording.
  }
}

async function runTask(taskId) {
  if (running.has(taskId)) return;
  running.add(taskId);
  cancelled.delete(taskId);

  try {
    setStatus(taskId, 'running');
    await setExecutionState(taskId, 'EXECUTING');

    let guard = 0;
    while (guard < 200) {
      guard += 1;
      if (cancelled.has(taskId)) break;

      const steps = all('SELECT * FROM task_steps WHERE task_id = ? ORDER BY seq', taskId);
      const pending = steps.filter((step) => step.status === 'pending');
      if (!pending.length) break;

      const doneSeqs = new Set(steps.filter((step) => step.status === 'done').map((step) => step.seq));
      const ready = pending.filter((step) => parseDependencies(step).every((dep) => doneSeqs.has(dep)));

      if (!ready.length) {
        for (const step of pending) {
          run(
            "UPDATE task_steps SET status = 'blocked', error = ?, finished_at = ? WHERE id = ?",
            'A step it depends on did not complete, so it was not attempted.',
            now(), step.id
          );
          emit(taskId, 'step_blocked', {
            stepId: step.id, seq: step.seq,
            message: 'A step it depends on did not complete, so it was not attempted.',
            code: 'DEPENDENCY_NOT_MET',
          });
        }
        break;
      }

      const gated = ready.filter((step) => needsApproval(step.effect));
      if (gated.length) {
        if (cancelled.has(taskId)) break;
        const step = gated[0];
        await setExecutionState(taskId, 'AWAITING_APPROVAL');
        const approvalId = askApproval(taskId, step);
        const decision = await waitForApproval(approvalId);
        if (cancelled.has(taskId)) break;
        if (decision !== 'approved') {
          run(
            "UPDATE task_steps SET status = 'rejected', error = ?, finished_at = ? WHERE id = ?",
            'You did not approve this step.', now(), step.id
          );
          emit(taskId, 'step_rejected', { stepId: step.id, seq: step.seq, title: step.title });
        } else {
          await setExecutionState(taskId, 'EXECUTING', { force: true });
          await executeOne(taskId, step);
        }
        continue;
      }

      // Independent steps run together, bounded by the concurrency limit.
      const wave = ready.slice(0, CONCURRENCY);
      await Promise.all(wave.map((step) => executeOne(taskId, step)));
    }

    const steps = all('SELECT * FROM task_steps WHERE task_id = ? ORDER BY seq', taskId);

    if (cancelled.has(taskId)) {
      run(
        "UPDATE tasks SET status = 'finished', outcome = 'cancelled', execution_state = 'CANCELLED', cancelled_at = ?, updated_at = ? WHERE id = ?",
        now(), now(), taskId
      );
      emit(taskId, 'state', { from: 'EXECUTING', to: 'CANCELLED' });
      emit(taskId, 'finished', { outcome: 'cancelled' });
      return;
    }

    await setExecutionState(taskId, 'VERIFYING');
    const verification = verifyTask(taskId, steps);
    run('UPDATE tasks SET verification_json = ? WHERE id = ?', JSON.stringify(verification), taskId);

    const report = buildReport(taskId, steps, verification);
    run('UPDATE tasks SET report_json = ? WHERE id = ?', JSON.stringify(report), taskId);

    const failed = steps.some((step) => step.status === 'failed');
    const blocked = steps.some((step) => step.status === 'blocked');
    const done = steps.filter((step) => step.status === 'done');

    let outcome;
    let finalState;
    if (verification.passed && done.length > 0 && done.length === steps.length) {
      outcome = 'done';
      finalState = 'COMPLETED';
    } else if (done.length === 0) {
      outcome = blocked ? 'blocked' : 'failed';
      finalState = blocked ? 'BLOCKED' : 'FAILED';
    } else if (failed || blocked) {
      outcome = 'partial';
      finalState = blocked && !failed ? 'BLOCKED' : 'FAILED';
    } else {
      outcome = 'partial';
      finalState = 'FAILED';
    }

    const result = composeResult(steps);
    const error = outcome === 'done'
      ? null
      : blocked
        ? 'Some steps could not run because a dependency was not met or no model is configured.'
        : 'One or more steps failed. The verification report says which.';

    run(
      'UPDATE tasks SET status = ?, outcome = ?, result = ?, error = ?, execution_state = ?, updated_at = ? WHERE id = ?',
      'finished', outcome, result, error, finalState, now(), taskId
    );
    emit(taskId, 'state', { from: 'VERIFYING', to: finalState, verification: verification.passed });
    emit(taskId, 'finished', { outcome, executionState: finalState, verification, report });
  } finally {
    running.delete(taskId);
    cancelled.delete(taskId);
    approvalWaits.forEach(() => {});
  }
}

// Verification is deterministic and checkable. It does not fact-check prose; it
// checks that the work exists, every step is terminal, dependencies were honoured
// and nothing failed. A model-based review is not attempted here.
export function verifyTask(taskId, steps = null) {
  const rows = steps || all('SELECT * FROM task_steps WHERE task_id = ? ORDER BY seq', taskId);
  const checks = [];

  const terminal = rows.every((step) => ['done', 'failed', 'blocked', 'rejected'].includes(step.status));
  checks.push({
    name: 'every step reached a terminal state',
    passed: terminal,
    detail: terminal ? `${rows.length} steps settled` : 'a step is still pending or running',
  });

  const failed = rows.filter((step) => step.status === 'failed' || step.status === 'rejected');
  checks.push({
    name: 'no step failed or was rejected',
    passed: failed.length === 0,
    detail: failed.length ? `failed: ${failed.map((step) => step.seq).join(', ')}` : null,
  });

  const done = rows.filter((step) => step.status === 'done');
  checks.push({
    name: 'at least one step produced a result',
    passed: done.length > 0,
    detail: done.length ? `${done.length} produced text` : 'nothing was produced',
  });

  const emptyOutput = done.filter((step) => !String(step.output || '').trim());
  checks.push({
    name: 'every produced result is non-empty',
    passed: emptyOutput.length === 0,
    detail: emptyOutput.length ? `empty: ${emptyOutput.map((step) => step.seq).join(', ')}` : null,
  });

  const doneSeqs = new Set(done.map((step) => step.seq));
  const unmet = rows.filter((step) => step.status === 'done' && parseDependencies(step).some((dep) => !doneSeqs.has(dep)));
  checks.push({
    name: 'every dependency was satisfied before its step ran',
    passed: unmet.length === 0,
    detail: unmet.length ? `unmet on: ${unmet.map((step) => step.seq).join(', ')}` : null,
  });

  return {
    passed: checks.every((check) => check.passed),
    checkedAt: now(),
    steps: rows.length,
    done: done.length,
    failed: failed.length,
    blocked: rows.filter((step) => step.status === 'blocked').length,
    checks,
  };
}

function buildReport(taskId, steps, verification) {
  const task = get('SELECT * FROM tasks WHERE id = ?', taskId);
  const startedMs = steps.reduce((earliest, step) => {
    const value = step.started_at ? new Date(step.started_at).getTime() : Infinity;
    return Math.min(earliest, value);
  }, Infinity);
  const finishedMs = steps.reduce((latest, step) => {
    const value = step.finished_at ? new Date(step.finished_at).getTime() : 0;
    return Math.max(latest, value);
  }, 0);
  return {
    taskId,
    title: task?.title,
    generatedAt: now(),
    durationMs: Number.isFinite(startedMs) && finishedMs ? Math.max(0, finishedMs - startedMs) : null,
    concurrency: CONCURRENCY,
    steps: steps.map((step) => ({
      seq: step.seq,
      agent: step.agent_slug,
      status: step.status,
      dependsOn: parseDependencies(step),
      attempts: step.attempts,
      verified: step.verification === 'passed',
      latencyMs: step.started_ms && step.finished_ms ? step.finished_ms - step.started_ms : null,
    })),
    verification,
    note: 'Verification checks presence and structure, not truth. Read the produced text before relying on it.',
  };
}

function composeResult(steps) {
  return steps
    .filter((step) => step.status === 'done' && step.output)
    .map((step) => `## ${step.agent_name} — ${step.title}\n\n${step.output}`)
    .join('\n\n---\n\n');
}

async function executeStep({ taskId, step, timeoutMs = 90_000 }) {
  const agent = getAgent(step.agent_slug);
  const system = [
    `You are ${agent?.name || step.agent_slug}, the ${agent?.role || 'specialist'} of ULTRON OS.`,
    `Your capability: ${agent?.capability || 'general assistance'}.`,
    'You produce text only. You cannot run commands, open the internet, or touch the user\'s accounts.',
    'Never claim you performed an action. If the task needs a real external action, say exactly what a person must do.',
    'Be concrete and brief. No filler, no restating the question, no invented sources.',
  ].join('\n');

  if (step.kind === 'deliver') {
    const prior = all(
      "SELECT agent_name, title, output FROM task_steps WHERE task_id = ? AND status = 'done' AND seq < ? ORDER BY seq",
      taskId, step.seq
    );
    const context = prior.map((row) => `From ${row.agent_name} (${row.title}):\n${row.output}`).join('\n\n');
    const { text } = await neon.complete({
      system,
      prompt: `${step.detail}\n\nWork already produced:\n${context || '(nothing yet)'}${await liveMarketBlock(step.agent_slug)}`,
      taskId,
      timeoutMs,
      temperature: 0.4,
    });
    return text;
  }

  // Dependency outputs are the only cross-step context a step receives.
  const deps = parseDependencies(step);
  const depRows = deps.length
    ? all(
      `SELECT agent_name, title, output FROM task_steps WHERE task_id = ? AND seq IN (${deps.map(() => '?').join(',')}) AND status = 'done' ORDER BY seq`,
      taskId, ...deps
    )
    : [];
  const contextBlock = depRows.length
    ? `\n\nOutput from the steps this one depends on:\n${depRows.map((row) => `From ${row.agent_name} (${row.title}):\n${row.output}`).join('\n\n')}`
    : '';

  const { text } = await neon.complete({
    system,
    prompt: `${step.detail}${contextBlock}${await liveMarketBlock(step.agent_slug)}`,
    taskId,
    timeoutMs,
    temperature: step.kind === 'reason' ? 0.3 : 0.6,
  });
  return text;
}

// ---------------------------------------------------------------- approvals

function askApproval(taskId, step) {
  const approvalId = id('apr');
  run(
    `INSERT INTO approvals (id, task_id, step_id, action, reason, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    approvalId, taskId, step.id,
    step.effect,
    `"${step.title}" would ${step.effect} something outside ULTRON OS. Nothing has happened yet.`,
    now()
  );
  run('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?', 'needs_you', now(), taskId);
  emit(taskId, 'approval_needed', {
    approvalId,
    stepId: step.id,
    seq: step.seq,
    action: step.effect,
    reason: `"${step.title}" would ${step.effect} something outside ULTRON OS.`,
  });
  return approvalId;
}

function waitForApproval(approvalId) {
  return new Promise((resolve) => {
    approvalWaits.set(approvalId, resolve);
    // Safety valve: if nobody answers within 30 minutes, treat it as a no.
    const timer = setTimeout(() => {
      if (approvalWaits.has(approvalId)) {
        approvalWaits.delete(approvalId);
        resolve('expired');
      }
    }, 30 * 60 * 1000);
    timer.unref?.();
  });
}

export function decideApproval({ approvalId, decision, userId }) {
  const row = get(
    'SELECT a.*, t.user_id FROM approvals a JOIN tasks t ON t.id = a.task_id WHERE a.id = ?',
    approvalId
  );
  // Another account's approval is indistinguishable from a missing one.
  if (!row || row.user_id !== userId) throw Object.assign(new Error('That approval does not exist.'), { status: 404 });
  if (row.status !== 'pending') {
    throw Object.assign(new Error('That approval was already decided.'), { status: 409 });
  }
  const approved = decision === 'approve';
  run(
    'UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?',
    approved ? 'approved' : 'denied', userId, now(), approvalId
  );
  const note = approved
    ? 'You approved this step. It will now be attempted.'
    : 'You denied this step. It is skipped and nothing external happened.';

  run('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?', 'running', now(), row.task_id);
  emit(row.task_id, 'approval_decided', { approvalId, approved, decision, note });

  const resolve = approvalWaits.get(approvalId);
  if (resolve) {
    approvalWaits.delete(approvalId);
    resolve(approved ? 'approved' : 'denied');
  }
  return approvalView(get('SELECT * FROM approvals WHERE id = ?', approvalId));
}

export function listApprovals(status = 'pending', userId = null) {
  if (!userId) return [];
  return all(
    `SELECT a.* FROM approvals a JOIN tasks t ON t.id = a.task_id
      WHERE a.status = ? AND t.user_id = ? ORDER BY a.created_at DESC LIMIT 50`,
    status, userId
  ).map(approvalView);
}

// ---------------------------------------------------------------- cancel

export function cancelTask(taskId, userId) {
  const task = get('SELECT * FROM tasks WHERE id = ? AND user_id = ?', taskId, userId);
  if (!task) throw Object.assign(new Error('Task not found.'), { status: 404 });
  if (task.status === 'finished') {
    throw Object.assign(new Error('That task already finished.'), { status: 409 });
  }
  cancelled.add(taskId);

  // Release any pending approval so the run loop can unwind.
  for (const [approvalId, resolve] of approvalWaits) {
    const row = get('SELECT * FROM approvals WHERE id = ?', approvalId);
    if (row && row.task_id === taskId) {
      run("UPDATE approvals SET status = 'cancelled', decided_at = ? WHERE id = ?", now(), approvalId);
      approvalWaits.delete(approvalId);
      resolve('denied');
    }
  }

  run(
    "UPDATE tasks SET status = 'finished', outcome = 'cancelled', execution_state = 'CANCELLED', cancelled_at = ?, updated_at = ? WHERE id = ?",
    now(), now(), taskId
  );
  emit(taskId, 'state', { from: task.execution_state || 'EXECUTING', to: 'CANCELLED' });
  emit(taskId, 'finished', { outcome: 'cancelled' });
  return taskView(taskId);
}

function failTask(taskId, err) {
  try {
    run(
      "UPDATE tasks SET status = 'finished', outcome = 'failed', execution_state = 'FAILED', error = ?, updated_at = ? WHERE id = ?",
      redact(err?.message || 'unknown error'), now(), taskId
    );
    emit(taskId, 'state', { from: 'EXECUTING', to: 'FAILED' });
    emit(taskId, 'finished', { outcome: 'failed', message: redact(err?.message || 'unknown error') });
  } catch {
    // Nothing left to do if even the failure cannot be recorded.
  } finally {
    running.delete(taskId);
  }
}

export function engineState() {
  return {
    concurrency: CONCURRENCY,
    running: [...running],
    states: EXECUTION_STATES,
    retryableCodes: [...RETRYABLE_CODES],
  };
}

export function executionStats(userId = null) {
  const scope = userId ? 'AND user_id = ?' : '';
  const params = userId ? [userId] : [];
  const rows = all(
    `SELECT execution_state, COUNT(*) AS n FROM tasks WHERE 1=1 ${scope} GROUP BY execution_state`, ...params
  );
  return rows.reduce((acc, row) => ({ ...acc, [row.execution_state || 'IDLE']: Number(row.n) }), {});
}

export function repairOrphans() {
  // A restart cannot resume a run; say so plainly instead of leaving a task
  // spinning forever.
  const stale = all("SELECT id FROM tasks WHERE status IN ('queued', 'running', 'needs_you')");
  for (const row of stale) {
    run(
      "UPDATE tasks SET status = 'finished', outcome = 'interrupted', execution_state = 'FAILED', error = ?, updated_at = ? WHERE id = ?",
      'The server restarted while this task was running, so it was stopped. Nothing else happened.',
      now(), row.id
    );
    emit(row.id, 'state', { from: 'EXECUTING', to: 'FAILED' });
    emit(row.id, 'finished', {
      outcome: 'interrupted',
      message: 'The server restarted while this task was running. Start it again to continue.',
    });
  }
  return stale.length;
}
