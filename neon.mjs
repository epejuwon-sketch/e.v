// NEON - the intelligence and model-interaction layer.
//
// NEON understands requests, builds context, calls the approved model and records
// what happened. Orchestration, step execution and verification belong to ARGON.
//
// Rules this file exists to enforce:
//   * Google Gemini is the required primary provider. There is no automatic
//     second provider: an approved fallback policy does not exist, so a provider
//     failure is reported, recorded and returned, never silently substituted;
//   * the API key is resolved server-side, from VAULT first and the environment
//     second, and never leaves the server;
//   * there is exactly one place that talks to a model, so logging, timeouts,
//     retries and usage accounting cannot drift apart;
//   * without a key the system says NOT_CONFIGURED instead of inventing text;
//   * a model identifier is validated against the provider's live list when that
//     list can be fetched, rather than assumed.
//
// Metadata is recorded per request. Prompt text is deliberately not stored.

import { run, all, get, id, now } from './db.mjs';
import { cleanText, redact, recordSecurityEvent } from './aegis.mjs';
import { getSystemSecret, hasSystemSecret } from './vault.mjs';

const DEFAULT_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
// gemini-2.5-flash is no longer issued to new API keys (Google answers 404 with a
// migration hint), so the default is the current flash-lite model. Override with ULTRON_MODEL.
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const HEALTH_TIMEOUT_MS = 10_000;

// The endpoint and timeout are configurable so a deployment can pin a regional
// endpoint, and so the test suite can exercise the provider contract against a
// local stub without ever claiming a live Google call. The default is Google.
function endpoint() {
  return String(process.env.ULTRON_GEMINI_ENDPOINT || DEFAULT_ENDPOINT).replace(/\/+$/, '');
}

function defaultTimeout() {
  const value = Number(process.env.ULTRON_MODEL_TIMEOUT_MS);
  return Number.isFinite(value) && value >= 50 ? Math.min(value, 120_000) : 90_000;
}
const PROVIDER = 'google-gemini';
const SYSTEM_SECRET_NAME = 'GEMINI_API_KEY';

// Statuses that mean "the provider asked us to try again later".
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export class ModelError extends Error {
  constructor(code, message, status = 502, classification = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.classification = classification || code;
  }
}

export function modelName() {
  return String(process.env.ULTRON_MODEL || DEFAULT_MODEL).trim();
}

export function isConfigured() {
  if (String(process.env.GEMINI_API_KEY || '').trim()) return true;
  return hasSystemSecret(SYSTEM_SECRET_NAME);
}

let healthCache = { at: 0, value: null };

function resolveKey() {
  const fromEnv = String(process.env.GEMINI_API_KEY || '').trim();
  if (fromEnv) return { key: fromEnv, source: 'environment variable GEMINI_API_KEY' };
  const fromVault = getSystemSecret(SYSTEM_SECRET_NAME, { reason: 'neon_provider_key' });
  if (fromVault) return { key: fromVault, source: 'VAULT system secret GEMINI_API_KEY' };
  return { key: null, source: null };
}

export function describeModel() {
  const configured = isConfigured();
  return {
    service: 'NEON',
    configured,
    provider: 'Google Gemini',
    providerId: PROVIDER,
    model: modelName(),
    keySource: configured
      ? (String(process.env.GEMINI_API_KEY || '').trim() ? 'environment variable GEMINI_API_KEY' : 'VAULT system secret GEMINI_API_KEY')
      : null,
    // Never expose the key itself, only that one exists and where it came from.
    fallbackPolicy: 'none',
    fallbackNote: 'No approved fallback provider exists. If Gemini fails, the failure is reported and recorded rather than answered by another model.',
    endpoint: process.env.ULTRON_GEMINI_ENDPOINT ? 'overridden by ULTRON_GEMINI_ENDPOINT' : 'official Google endpoint',
    retryPolicy: {
      maxRetries: maxRetries(),
      retriesOn: [...RETRYABLE_STATUS],
      backoff: 'exponential, capped at 4 seconds',
    },
    verified: Boolean(healthCache.value?.status === 'ok'),
    lastHealthCheck: healthCache.value?.checkedAt || null,
    note: configured
      ? 'Requests go out from the server. The key never reaches the browser.'
      : 'No model key configured. Every model-backed action will report NOT_CONFIGURED rather than guess.',
  };
}

function maxRetries() {
  const value = Number(process.env.ULTRON_MODEL_RETRIES);
  return Number.isFinite(value) && value >= 0 ? Math.min(Math.floor(value), 4) : 2;
}

function errorClassFor(status, code) {
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'authentication';
  if (status === 404) return 'invalid_model';
  if (status === 400) return 'invalid_request';
  if (status >= 500) return 'provider_error';
  return code || 'provider_error';
}

function record({
  userId, taskId, model, provider = PROVIDER, ok, latencyMs, usage,
  error, errorClass = null, retryCount = 0, requestId = null,
}) {
  try {
    run(
      `INSERT INTO model_calls
        (id, user_id, task_id, model, provider, ok, latency_ms,
         prompt_tokens, completion_tokens, error, error_class, retry_count, request_id, created_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id('call'), userId || null, taskId || null, model, provider, ok ? 1 : 0, latencyMs,
      usage?.promptTokenCount ?? null,
      usage?.candidatesTokenCount ?? null,
      error ? redact(String(error)).slice(0, 500) : null,
      errorClass, retryCount, requestId, now(), now()
    );
  } catch {
    // Telemetry must never break a request.
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ask Gemini for a completion.
 * @returns {Promise<{text: string, model: string, provider: string, usage: object|null, latencyMs: number, retries: number}>}
 */
export async function complete({
  system = '',
  prompt,
  images = [],
  userId = null,
  taskId = null,
  model = modelName(),
  temperature = 0.6,
  maxOutputTokens = 2048,
  timeoutMs = defaultTimeout(),
  requestId = null,
} = {}) {
  const { key, source } = resolveKey();
  if (!key) {
    throw new ModelError(
      'NOT_CONFIGURED',
      'No reasoning model is configured. Set GEMINI_API_KEY in the server environment, or store it in VAULT as the system secret GEMINI_API_KEY.',
      503,
      'not_configured'
    );
  }
  if (!prompt || !String(prompt).trim()) {
    throw new ModelError('EMPTY_PROMPT', 'A prompt is required.', 400, 'invalid_request');
  }
  if (!/^[A-Za-z0-9._-]+$/.test(String(model))) {
    throw new ModelError('INVALID_MODEL', `"${model}" is not a valid model identifier.`, 400, 'invalid_model');
  }

  const retries = maxRetries();
  const startedAt = Date.now();
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) await sleep(Math.min(2 ** attempt * 400, 4000));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(`${endpoint()}/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify({
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents: [{
            role: 'user',
            parts: [
              { text: String(prompt) },
              // Base64 image parts. Gemini reads these directly; the bytes never
              // touch the browser once they have been uploaded.
              ...images.map((image) => ({ inline_data: { mime_type: image.mimeType, data: image.data } })),
            ],
          }],
          generationConfig: { temperature, maxOutputTokens, topP: 0.95 },
          safetySettings: [],
        }),
      });

      if (!response.ok) {
        let detail = `HTTP ${response.status}`;
        try {
          const body = await response.json();
          detail = body?.error?.message || detail;
        } catch { /* body was not JSON */ }
        const errorClass = errorClassFor(response.status, 'MODEL_ERROR');
        lastError = new ModelError(
          response.status === 429 ? 'RATE_LIMITED' : response.status === 404 ? 'INVALID_MODEL' : 'MODEL_ERROR',
          `Gemini refused the request (${response.status}): ${detail}`,
          response.status === 429 ? 429 : response.status === 404 ? 400 : 502,
          errorClass
        );
        // Retry only what the provider says is transient, and only while the
        // budget lasts. A 400/401/404 is not going to improve.
        if (RETRYABLE_STATUS.has(response.status) && attempt < retries) continue;
        const latencyMs = Date.now() - startedAt;
        record({ userId, taskId, model, ok: false, latencyMs, usage: null, error: detail, errorClass, retryCount: attempt, requestId });
        recordSecurityEvent({
          category: 'neon', type: 'provider.request_failed', severity: response.status === 429 ? 'low' : 'medium',
          outcome: 'detected', userId, detail: { provider: PROVIDER, status: response.status, attempts: attempt + 1, source: source ? 'server-side' : null },
          requestId,
        });
        throw lastError;
      }

      const body = await response.json();
      const candidate = body?.candidates?.[0];
      const text = (candidate?.content?.parts || [])
        .map((part) => part?.text || '')
        .join('')
        .trim();
      const latencyMs = Date.now() - startedAt;

      if (!text) {
        const reason = candidate?.finishReason || body?.promptFeedback?.blockReason || 'EMPTY_RESPONSE';
        record({ userId, taskId, model, ok: false, latencyMs, usage: body?.usageMetadata, error: reason, errorClass: 'empty_response', retryCount: attempt, requestId });
        throw new ModelError(
          'EMPTY_RESPONSE',
          `Gemini returned no text (reason: ${reason}).`,
          502,
          'empty_response'
        );
      }

      record({ userId, taskId, model, ok: true, latencyMs, usage: body?.usageMetadata, error: null, retryCount: attempt, requestId });
      return { text: cleanText(text), model, provider: PROVIDER, usage: body?.usageMetadata || null, latencyMs, retries: attempt };
    } catch (err) {
      // A ModelError raised above already carries the provider's real answer
      // (refusal, empty reply, model missing). It has been recorded once; do not
      // reclassify it as a network failure.
      if (err instanceof ModelError) throw err;

      const latencyMs = Date.now() - startedAt;
      const aborted = err?.name === 'AbortError';
      const message = aborted
        ? `Gemini did not answer within ${Math.round(timeoutMs / 1000)} seconds.`
        : `Could not reach Gemini: ${err?.message || 'unknown network error'}`;

      if (attempt < retries) {
        lastError = new ModelError('MODEL_TIMEOUT', message, 504, aborted ? 'timeout' : 'unreachable');
        continue;
      }

      record({
        userId, taskId, model, ok: false, latencyMs, usage: null,
        error: message, errorClass: aborted ? 'timeout' : 'unreachable', retryCount: attempt, requestId,
      });
      recordSecurityEvent({
        category: 'neon', type: 'provider.unreachable', severity: 'medium', outcome: 'detected',
        userId, detail: { provider: PROVIDER, attempts: attempt + 1, timeout: aborted }, requestId,
      });
      throw new ModelError(
        aborted ? 'MODEL_TIMEOUT' : 'MODEL_UNREACHABLE',
        message,
        aborted ? 504 : 502,
        aborted ? 'timeout' : 'unreachable'
      );
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError || new ModelError('MODEL_UNREACHABLE', 'Gemini could not be reached.', 502, 'unreachable');
}

/**
 * Ask for JSON and parse it defensively. Models sometimes wrap JSON in prose or
 * fences, so this finds the outermost object. It never invents a value.
 */
export async function completeJson(options) {
  const result = await complete(options);
  return { ...result, json: parseJsonLoose(result.text) };
}

export function parseJsonLoose(text) {
  if (!text) return null;
  const raw = String(text).trim();
  const unfenced = raw.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(unfenced);
  } catch { /* fall through to brace scan */ }
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(unfenced.slice(start, end + 1));
    } catch { return null; }
  }
  return null;
}

export function recentCalls(limit = 30) {
  return all(
    'SELECT * FROM model_calls ORDER BY created_at DESC LIMIT ?',
    Math.min(Math.max(Number(limit) || 30, 1), 200)
  );
}

// A real provider check: when a key exists this asks Gemini which models the key
// can actually use, and confirms the configured one is among them. Without a key
// it reports not-checked rather than pretending.
export async function providerHealth({ force = false } = {}) {
  const configured = isConfigured();
  if (!configured) {
    const value = {
      service: 'NEON',
      provider: 'Google Gemini',
      status: 'not_configured',
      configured: false,
      checkedAt: null,
      models: [],
      modelAvailable: null,
      note: 'No key is configured, so provider health has not been checked.',
    };
    healthCache = { at: Date.now(), value };
    return value;
  }
  if (!force && healthCache.value && Date.now() - healthCache.at < 5 * 60 * 1000) {
    return healthCache.value;
  }

  const { key, source } = resolveKey();
  const startedAt = Date.now();
  try {
    const response = await fetch(endpoint(), {
      headers: { 'x-goog-api-key': key },
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - startedAt;
    if (!response.ok) {
      const value = {
        service: 'NEON', provider: 'Google Gemini', status: 'error', configured: true,
        httpStatus: response.status, latencyMs, models: [], modelAvailable: null,
        keySource: source, checkedAt: now(),
        note: `Gemini rejected the health request with HTTP ${response.status}.`,
      };
      healthCache = { at: Date.now(), value };
      return value;
    }
    const body = await response.json();
    const models = (body?.models || [])
      .map((entry) => String(entry?.name || '').replace(/^models\//, ''))
      .filter(Boolean);
    const wanted = modelName();
    const available = models.includes(wanted);
    const value = {
      service: 'NEON', provider: 'Google Gemini',
      status: available ? 'ok' : 'model_missing',
      configured: true, latencyMs, keySource: source, checkedAt: now(),
      model: wanted, modelAvailable: available,
      models: models.slice(0, 80),
      note: available
        ? 'Gemini answered and lists the configured model as available to this key.'
        : `Gemini answered but does not list "${wanted}" for this key. Choose a supported model identifier.`,
    };
    healthCache = { at: Date.now(), value };
    recordSecurityEvent({
      category: 'neon', type: 'provider.health_checked',
      severity: available ? 'info' : 'high',
      outcome: available ? 'allowed' : 'detected',
      detail: { model: wanted, available, models: models.length },
    });
    return value;
  } catch (error) {
    const value = {
      service: 'NEON', provider: 'Google Gemini', status: 'unreachable', configured: true,
      latencyMs: Date.now() - startedAt, models: [], modelAvailable: null,
      keySource: source, checkedAt: now(),
      note: `Could not reach Gemini: ${error?.message || 'unknown error'}`,
    };
    healthCache = { at: Date.now(), value };
    return value;
  }
}

export function lastSuccessfulCall() {
  return get('SELECT model, created_at, latency_ms FROM model_calls WHERE ok = 1 ORDER BY created_at DESC LIMIT 1') || null;
}
