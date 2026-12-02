// WORKSPACES - personal records that belong to one user.
//
// Everything stored here is either entered by the user or explicitly labelled as
// not connected. There is no import from a bank, a shop, a device or a health
// service, because no such connector exists in this build.
//
// Amounts are integers in minor units (cents). No floating point money.

import { all, get, run, id, now } from './db.mjs';

const WELLBEING_KINDS = ['routine', 'activity', 'habit', 'rest', 'note'];
const FINANCE_KINDS = ['income', 'expense', 'budget', 'goal'];
const SHOPPING_STATUSES = ['wanted', 'saved', 'bought'];
const DEVICE_STATES = ['registered', 'unknown'];

function cleanText(value, max = 2000) {
  return String(value ?? '').trim().slice(0, max);
}

function isoOrNow(value) {
  if (!value) return now();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? now() : date.toISOString();
}

function bad(message, code) {
  return Object.assign(new Error(message), { status: 400, code });
}

function notFound(message = 'That record does not exist.') {
  return Object.assign(new Error(message), { status: 404, code: 'NOT_FOUND' });
}

// ---------------------------------------------------------------- wellbeing

export function listWellbeing(userId, { limit = 100, kind = null } = {}) {
  const rows = kind
    ? all(
      'SELECT * FROM wellbeing_entries WHERE user_id = ? AND kind = ? ORDER BY occurred_at DESC LIMIT ?',
      userId, kind, Math.min(Math.max(Number(limit) || 100, 1), 500)
    )
    : all(
      'SELECT * FROM wellbeing_entries WHERE user_id = ? ORDER BY occurred_at DESC LIMIT ?',
      userId, Math.min(Math.max(Number(limit) || 100, 1), 500)
    );
  return rows;
}

export function createWellbeing(userId, body = {}) {
  const kind = WELLBEING_KINDS.includes(String(body.kind)) ? String(body.kind) : 'note';
  const title = cleanText(body.title, 160);
  if (!title) throw bad('Give this entry a title.', 'MISSING_TITLE');
  const metric = body.metric === undefined || body.metric === null || body.metric === ''
    ? null
    : Number(body.metric);
  if (metric !== null && !Number.isFinite(metric)) throw bad('The metric must be a number.', 'BAD_METRIC');
  const entryId = id('wbh');
  const at = now();
  run(
    `INSERT INTO wellbeing_entries (id, user_id, kind, title, detail, metric, unit, occurred_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    entryId, userId, kind, title, cleanText(body.detail, 4000) || null, metric,
    cleanText(body.unit, 20) || null, isoOrNow(body.occurredAt), at, at
  );
  return get('SELECT * FROM wellbeing_entries WHERE id = ?', entryId);
}

export function deleteWellbeing(userId, entryId) {
  const row = get('SELECT id FROM wellbeing_entries WHERE id = ? AND user_id = ?', entryId, userId);
  if (!row) return false;
  run('DELETE FROM wellbeing_entries WHERE id = ?', row.id);
  return true;
}

export function wellbeingSummary(userId) {
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const rows = all(
    'SELECT kind, COUNT(*) AS n FROM wellbeing_entries WHERE user_id = ? AND occurred_at >= ? GROUP BY kind',
    userId, since
  );
  const total = get('SELECT COUNT(*) AS n FROM wellbeing_entries WHERE user_id = ?', userId);
  return {
    total: Number(total?.n) || 0,
    lastSevenDays: rows.reduce((acc, row) => ({ ...acc, [row.kind]: Number(row.n) }), {}),
    note: 'All entries are yours, entered by hand. No health service is connected, so no metric is imported or inferred.',
  };
}

// ---------------------------------------------------------------- finance

export function listFinance(userId, { limit = 200 } = {}) {
  return all(
    'SELECT * FROM finance_entries WHERE user_id = ? ORDER BY occurred_at DESC LIMIT ?',
    userId, Math.min(Math.max(Number(limit) || 200, 1), 500)
  );
}

export function createFinance(userId, body = {}) {
  const kind = FINANCE_KINDS.includes(String(body.kind)) ? String(body.kind) : 'expense';
  const label = cleanText(body.label, 160);
  if (!label) throw bad('Give the entry a label.', 'MISSING_LABEL');
  const amount = Number(body.amount);
  if (!Number.isFinite(amount)) throw bad('The amount must be a number.', 'BAD_AMOUNT');
  if (Math.abs(amount) > 1_000_000_000) throw bad('That amount is out of range.', 'BAD_AMOUNT');
  const currency = cleanText(body.currency, 3).toUpperCase() || 'USD';
  if (!/^[A-Z]{3}$/.test(currency)) throw bad('Use a three-letter currency code.', 'BAD_CURRENCY');
  const entryId = id('fin');
  run(
    `INSERT INTO finance_entries (id, user_id, kind, label, amount_cents, currency, category, occurred_at, note, origin, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?)`,
    entryId, userId, kind, label, Math.round(amount * 100), currency,
    cleanText(body.category, 60) || null, isoOrNow(body.occurredAt), cleanText(body.note, 2000) || null, now()
  );
  return get('SELECT * FROM finance_entries WHERE id = ?', entryId);
}

export function deleteFinance(userId, entryId) {
  const row = get('SELECT id FROM finance_entries WHERE id = ? AND user_id = ?', entryId, userId);
  if (!row) return false;
  run('DELETE FROM finance_entries WHERE id = ?', row.id);
  return true;
}

export function financeSummary(userId) {
  const rows = all(
    'SELECT kind, currency, COUNT(*) AS n, SUM(amount_cents) AS total FROM finance_entries WHERE user_id = ? GROUP BY kind, currency',
    userId
  );
  const byKind = {};
  for (const row of rows) {
    byKind[row.kind] = byKind[row.kind] || {};
    byKind[row.kind][row.currency] = { count: Number(row.n), totalCents: Number(row.total) || 0 };
  }
  const connected = all(
    "SELECT COUNT(*) AS n FROM finance_entries WHERE user_id = ? AND origin != 'manual'", userId
  );
  return {
    byKind,
    connectedEntries: Number(connected?.n) || 0,
    note: 'Every figure here was entered by hand. No bank or account connection exists in this build, so nothing is verified account data.',
  };
}

// ---------------------------------------------------------------- shopping

export function listShopping(userId, { status = null } = {}) {
  return status && SHOPPING_STATUSES.includes(String(status))
    ? all('SELECT * FROM shopping_items WHERE user_id = ? AND status = ? ORDER BY updated_at DESC LIMIT 300', userId, status)
    : all('SELECT * FROM shopping_items WHERE user_id = ? ORDER BY updated_at DESC LIMIT 300', userId);
}

export function createShopping(userId, body = {}) {
  const name = cleanText(body.name, 160);
  if (!name) throw bad('Give the item a name.', 'MISSING_NAME');
  const quantity = Math.max(1, Math.min(Number(body.quantity) || 1, 999));
  const price = body.price === undefined || body.price === null || body.price === ''
    ? null
    : Math.round(Number(body.price) * 100);
  if (price !== null && !Number.isFinite(price)) throw bad('The price must be a number.', 'BAD_PRICE');
  const itemId = id('shp');
  const at = now();
  run(
    `INSERT INTO shopping_items (id, user_id, name, quantity, note, price_cents, currency, source, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'wanted', ?, ?)`,
    itemId, userId, name, quantity, cleanText(body.note, 1000) || null, price,
    (cleanText(body.currency, 3).toUpperCase() || 'USD'), cleanText(body.source, 120) || 'manual entry', at, at
  );
  return get('SELECT * FROM shopping_items WHERE id = ?', itemId);
}

export function updateShopping(userId, itemId, body = {}) {
  const row = get('SELECT * FROM shopping_items WHERE id = ? AND user_id = ?', itemId, userId);
  if (!row) throw notFound();
  const status = SHOPPING_STATUSES.includes(String(body.status)) ? String(body.status) : row.status;
  run(
    'UPDATE shopping_items SET status = ?, quantity = ?, note = ?, updated_at = ? WHERE id = ?',
    status,
    body.quantity === undefined ? row.quantity : Math.max(1, Math.min(Number(body.quantity) || 1, 999)),
    body.note === undefined ? row.note : (cleanText(body.note, 1000) || null),
    now(), row.id
  );
  return get('SELECT * FROM shopping_items WHERE id = ?', row.id);
}

export function deleteShopping(userId, itemId) {
  const row = get('SELECT id FROM shopping_items WHERE id = ? AND user_id = ?', itemId, userId);
  if (!row) return false;
  run('DELETE FROM shopping_items WHERE id = ?', row.id);
  return true;
}

export function shoppingSummary(userId) {
  const rows = all('SELECT status, COUNT(*) AS n FROM shopping_items WHERE user_id = ? GROUP BY status', userId);
  return {
    byStatus: rows.reduce((acc, row) => ({ ...acc, [row.status]: Number(row.n) }), {}),
    priceSource: 'manual',
    note: 'Prices are what you typed. No shop is connected, so no live price, stock level or order confirmation exists.',
  };
}

// ---------------------------------------------------------------- devices (ORBIT)

const DEVICE_KINDS = ['phone', 'tablet', 'laptop', 'desktop', 'watch', 'speaker', 'sensor', 'other'];

export function listDevices(userId) {
  return all('SELECT * FROM devices WHERE user_id = ? ORDER BY created_at', userId).map((row) => ({
    ...row,
    // A registered device is never presented as connected or verified.
    connection_state: DEVICE_STATES.includes(row.connection_state) ? row.connection_state : 'unknown',
    verified: Boolean(row.verified_at),
  }));
}

export function registerDevice(userId, body = {}) {
  const name = cleanText(body.name, 120);
  if (!name) throw bad('Give the device a name.', 'MISSING_NAME');
  const kind = DEVICE_KINDS.includes(String(body.kind)) ? String(body.kind) : 'other';
  const deviceId = id('dev');
  const at = now();
  run(
    `INSERT INTO devices (id, user_id, name, kind, identifier, connection_state, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'registered', ?, ?, ?)`,
    deviceId, userId, name, kind, cleanText(body.identifier, 120) || null,
    cleanText(body.notes, 1000) || null, at, at
  );
  return get('SELECT * FROM devices WHERE id = ?', deviceId);
}

export function deleteDevice(userId, deviceId) {
  const row = get('SELECT id FROM devices WHERE id = ? AND user_id = ?', deviceId, userId);
  if (!row) return false;
  run('DELETE FROM devices WHERE id = ?', row.id);
  return true;
}

export function deviceStatus(userId) {
  const rows = all('SELECT connection_state, COUNT(*) AS n FROM devices WHERE user_id = ? GROUP BY connection_state', userId);
  return {
    service: 'ORBIT',
    state: 'not_connected',
    registered: rows.reduce((total, row) => total + Number(row.n), 0),
    connected: 0,
    verified: 0,
    byState: rows.reduce((acc, row) => ({ ...acc, [row.connection_state]: Number(row.n) }), {}),
    note: 'Devices are records you add. ORBIT has no connector in this build, so no device is reported as connected or verified.',
  };
}

// ---------------------------------------------------------------- watchlist (Trading)

export function listWatchlist(userId) {
  return all('SELECT * FROM market_watchlist WHERE user_id = ? ORDER BY symbol', userId);
}

export function addWatchlist(userId, body = {}) {
  const symbol = cleanText(body.symbol, 20).toUpperCase();
  if (!/^[A-Z0-9.\-]{1,15}$/.test(symbol)) throw bad('Use a short ticker such as AAPL.', 'BAD_SYMBOL');
  if (get('SELECT id FROM market_watchlist WHERE user_id = ? AND symbol = ?', userId, symbol)) {
    throw Object.assign(new Error('That symbol is already on the watchlist.'), { status: 409, code: 'DUPLICATE' });
  }
  const watchId = id('wch');
  run(
    'INSERT INTO market_watchlist (id, user_id, symbol, label, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    watchId, userId, symbol, cleanText(body.label, 120) || null, cleanText(body.note, 500) || null, now()
  );
  return get('SELECT * FROM market_watchlist WHERE id = ?', watchId);
}

export function removeWatchlist(userId, watchId) {
  const row = get('SELECT id FROM market_watchlist WHERE id = ? AND user_id = ?', watchId, userId);
  if (!row) return false;
  run('DELETE FROM market_watchlist WHERE id = ?', row.id);
  return true;
}

// ---------------------------------------------------------------- savings
//
// A savings goal is a plan you type in, not an account ULTRON holds. Nothing is
// transferred, and a goal marked manual is never presented as a bank balance.
// A provider-supplied balance can only arrive through a configured connector and
// is stored with origin 'connected' plus its verification time.

export function listSavings(userId) {
  return all('SELECT * FROM savings_goals WHERE user_id = ? ORDER BY created_at DESC', userId).map((row) => ({
    ...row,
    target: row.target_cents / 100,
    saved: row.saved_cents / 100,
    progress: row.target_cents > 0 ? Math.min(1, Math.max(0, row.saved_cents / row.target_cents)) : 0,
    verified: Boolean(row.balance_verified_at),
    label_origin: row.origin === 'connected' ? 'connected account' : 'manual entry',
  }));
}

function centsFromAmount(value, field) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw bad(`The ${field} must be a positive number.`, 'BAD_AMOUNT');
  if (amount > 1_000_000_000) throw bad(`The ${field} is out of range.`, 'BAD_AMOUNT');
  return Math.round(amount * 100);
}

function cleanCurrency(value) {
  const currency = cleanText(value, 3).toUpperCase() || 'USD';
  if (!/^[A-Z]{3}$/.test(currency)) throw bad('Use a three-letter currency code.', 'BAD_CURRENCY');
  return currency;
}

export function createSavings(userId, body = {}) {
  const label = cleanText(body.label, 160);
  if (!label) throw bad('Give the goal a name.', 'MISSING_LABEL');
  const target = centsFromAmount(body.target, 'target');
  const saved = body.saved === undefined || body.saved === null || body.saved === '' ? 0 : centsFromAmount(body.saved, 'amount saved');
  const goalId = id('sav');
  const at = now();
  run(
    `INSERT INTO savings_goals (id, user_id, label, target_cents, saved_cents, currency, origin, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
    goalId, userId, label, target, saved, cleanCurrency(body.currency), at, at
  );
  return get('SELECT * FROM savings_goals WHERE id = ?', goalId);
}

export function updateSavings(userId, goalId, body = {}) {
  const row = get('SELECT * FROM savings_goals WHERE id = ? AND user_id = ?', goalId, userId);
  if (!row) throw notFound('That savings goal does not exist.');
  if (row.origin === 'connected') {
    throw Object.assign(
      new Error('This balance comes from a connected provider and cannot be edited by hand. Disconnect the provider first.'),
      { status: 409, code: 'CONNECTED_BALANCE' }
    );
  }
  const target = body.target === undefined ? row.target_cents : centsFromAmount(body.target, 'target');
  const saved = body.saved === undefined ? row.saved_cents : centsFromAmount(body.saved, 'amount saved');
  run(
    'UPDATE savings_goals SET label = ?, target_cents = ?, saved_cents = ?, currency = ?, updated_at = ? WHERE id = ?',
    body.label === undefined ? row.label : (cleanText(body.label, 160) || row.label),
    target, saved,
    body.currency === undefined ? row.currency : cleanCurrency(body.currency),
    now(), row.id
  );
  return get('SELECT * FROM savings_goals WHERE id = ?', row.id);
}

export function deleteSavings(userId, goalId) {
  const row = get('SELECT id FROM savings_goals WHERE id = ? AND user_id = ?', goalId, userId);
  if (!row) return false;
  run('DELETE FROM savings_goals WHERE id = ?', row.id);
  return true;
}

export function savingsSummary(userId) {
  const goals = listSavings(userId);
  const manual = goals.filter((goal) => goal.origin !== 'connected');
  const connected = goals.filter((goal) => goal.origin === 'connected');
  const totals = {};
  for (const goal of goals) {
    const entry = totals[goal.currency] || { targetCents: 0, savedCents: 0, goals: 0 };
    entry.targetCents += goal.target_cents;
    entry.savedCents += goal.saved_cents;
    entry.goals += 1;
    totals[goal.currency] = entry;
  }
  return {
    goals: goals.length,
    manualGoals: manual.length,
    connectedGoals: connected.length,
    totals,
    note: connected.length
      ? 'Manual goals are your own plan. Connected balances are supplied by a provider and carry a verification time.'
      : 'Every goal here is a plan you typed in. No bank or savings account is connected, and ULTRON does not hold or move money.',
  };
}

// ---------------------------------------------------------------- trading sessions

export function recordTradingSession(userId, { mode = 'simulator', acknowledged = false, note = null } = {}) {
  const sessionId = id('trd');
  run(
    'INSERT INTO trading_sessions (id, user_id, mode, acknowledged, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    sessionId, userId, String(mode).slice(0, 20), acknowledged ? 1 : 0, cleanText(note, 300) || null, now()
  );
  return get('SELECT * FROM trading_sessions WHERE id = ?', sessionId);
}

export function listTradingSessions(userId, limit = 20) {
  return all(
    'SELECT * FROM trading_sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
    userId, Math.min(Math.max(Number(limit) || 20, 1), 100)
  );
}
