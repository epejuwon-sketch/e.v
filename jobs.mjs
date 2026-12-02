// JOBS - the background job infrastructure.
//
// A job is a row, not a promise. That means a job survives a restart, is retried
// a bounded number of times, and its failure is visible instead of silent.
//
// There is one worker loop in the server process. It is intentionally small: the
// work ULTRON needs in the background is maintenance (retention) rather than
// long-running agent execution, which stays in ARGON where its progress is
// streamed.

import { all, get, run, id, now } from './db.mjs';

const handlers = new Map();
let timer = null;
let processing = false;

export function registerHandler(type, fn) {
  if (typeof fn !== 'function') throw new Error('A job handler must be a function.');
  handlers.set(String(type), fn);
}

export function enqueue({ type, payload = {}, runAfter = null, maxAttempts = 3 }) {
  const jobId = id('job');
  const at = now();
  run(
    `INSERT INTO jobs (id, type, payload, status, attempts, max_attempts, run_after, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 0, ?, ?, ?, ?)`,
    jobId, String(type), JSON.stringify(payload).slice(0, 8000),
    Math.min(Math.max(Number(maxAttempts) || 3, 1), 10),
    runAfter || at, at, at
  );
  return jobId;
}

function claimNext() {
  const row = get(
    "SELECT * FROM jobs WHERE status = 'pending' AND run_after <= ? ORDER BY created_at ASC LIMIT 1",
    now()
  );
  if (!row) return null;
  const result = run(
    "UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
    now(), now(), row.id
  );
  if (!Number(result.changes)) return null; // another worker took it
  return get('SELECT * FROM jobs WHERE id = ?', row.id);
}

function finish(jobId) {
  run("UPDATE jobs SET status = 'done', updated_at = ?, finished_at = ?, last_error = NULL WHERE id = ?", now(), now(), jobId);
}

function reschedule(job) {
  const attempts = Number(job.attempts) || 1;
  if (attempts >= Number(job.max_attempts)) {
    run("UPDATE jobs SET status = 'failed', updated_at = ?, finished_at = ? WHERE id = ?", now(), now(), job.id);
    return 'failed';
  }
  const delayMs = Math.min(2 ** attempts * 1000, 60_000);
  run(
    "UPDATE jobs SET status = 'pending', run_after = ?, updated_at = ? WHERE id = ?",
    new Date(Date.now() + delayMs).toISOString(), now(), job.id
  );
  return 'retrying';
}

// Runs at most one job. Exported so a test can drive the queue without waiting.
export async function tick() {
  if (processing) return null;
  processing = true;
  try {
    const job = claimNext();
    if (!job) return null;

    const handler = handlers.get(job.type);
    if (!handler) {
      run(
        "UPDATE jobs SET status = 'failed', last_error = ?, updated_at = ?, finished_at = ? WHERE id = ?",
        `No handler registered for job type "${job.type}".`, now(), now(), job.id
      );
      return { id: job.id, type: job.type, status: 'failed' };
    }

    try {
      const payload = JSON.parse(job.payload || '{}');
      const result = await handler(payload, job);
      finish(job.id);
      return { id: job.id, type: job.type, status: 'done', result: result ?? null };
    } catch (error) {
      run('UPDATE jobs SET last_error = ? WHERE id = ?', String(error?.message || error).slice(0, 1000), job.id);
      const status = reschedule(job);
      return { id: job.id, type: job.type, status };
    }
  } finally {
    processing = false;
  }
}

export function start({ intervalMs = 15000 } = {}) {
  if (timer) return stop;
  const loop = async () => {
    try {
      // Drain a small burst, then wait for the next interval.
      for (let index = 0; index < 5; index += 1) {
        const ran = await tick();
        if (!ran) break;
      }
    } catch {
      // The worker must survive its own errors; every job records its own failure.
    }
    timer = setTimeout(loop, intervalMs);
    timer.unref?.();
  };
  timer = setTimeout(loop, 1000);
  timer.unref?.();
  return stop;
}

export function stop() {
  if (timer) clearTimeout(timer);
  timer = null;
}

export function status() {
  const rows = all('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status');
  const counts = rows.reduce((acc, row) => ({ ...acc, [row.status]: Number(row.n) }), {});
  const newest = get('SELECT type, status, last_error, updated_at FROM jobs ORDER BY updated_at DESC LIMIT 1');
  let oldestPending = null;
  try {
    oldestPending = get("SELECT MIN(run_after) AS due FROM jobs WHERE status = 'pending'")?.due || null;
  } catch { /* no jobs yet */ }
  return {
    service: 'Jobs',
    state: timer ? 'worker_running' : 'worker_stopped',
    registeredHandlers: [...handlers.keys()],
    counts,
    pendingDueAt: oldestPending,
    newest: newest
      ? { type: newest.type, status: newest.status, lastError: newest.last_error, updatedAt: newest.updated_at }
      : null,
  };
}

export function listJobs(limit = 50) {
  return all('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?', Math.min(Math.max(Number(limit) || 50, 1), 200));
}

export function resetForTests() {
  handlers.clear();
  stop();
}
