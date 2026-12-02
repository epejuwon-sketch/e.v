// LOGGING - one structured line per event.
//
// Every line is JSON with a level, a message, a time and whatever fields the
// caller supplied. Credentials never reach a log line: values are passed through
// the same redaction the rest of the system uses, and known secret-bearing field
// names are removed outright.
//
// Set ULTRON_LOG=off to silence output (tests do this), or ULTRON_LOG_LEVEL to
// one of debug | info | warn | error.

import { randomUUID } from 'node:crypto';
import { redact } from './aegis.mjs';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const SILENT = process.env.ULTRON_LOG === 'off';
const MIN = LEVELS[String(process.env.ULTRON_LOG_LEVEL || 'info').toLowerCase()] || LEVELS.info;

// Field names whose values must never be written, whatever they contain.
const FORBIDDEN_FIELDS = new Set([
  'password', 'password_hash', 'passwordhash', 'salt', 'token', 'secret', 'api_key', 'apikey',
  'authorization', 'cookie', 'set-cookie', 'private_key', 'privatekey', 'credential', 'ciphertext',
]);

function scrub(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 4) return '[deep]';
  if (typeof value === 'string') return redact(value).slice(0, 2000);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => scrub(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, inner] of Object.entries(value)) {
      if (FORBIDDEN_FIELDS.has(key.toLowerCase())) {
        out[key] = '[redacted]';
        continue;
      }
      out[key] = scrub(inner, depth + 1);
    }
    return out;
  }
  return String(value);
}

function write(level, message, fields = {}) {
  if (SILENT || LEVELS[level] < MIN) return;
  const line = {
    time: new Date().toISOString(),
    level,
    message: redact(String(message)).slice(0, 500),
    ...scrub(fields),
  };
  const text = JSON.stringify(line);
  if (level === 'error') process.stderr.write(`${text}\n`);
  else process.stdout.write(`${text}\n`);
}

export const log = {
  debug: (message, fields) => write('debug', message, fields),
  info: (message, fields) => write('info', message, fields),
  warn: (message, fields) => write('warn', message, fields),
  error: (message, fields) => write('error', message, fields),
};

export function newRequestId() {
  return randomUUID();
}

// A small in-process counter set, useful for a log line without a metrics service.
export function makeCounter() {
  const counts = new Map();
  return {
    inc(key) { counts.set(key, (counts.get(key) || 0) + 1); },
    snapshot() { return Object.fromEntries(counts); },
  };
}
