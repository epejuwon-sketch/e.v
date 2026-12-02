// CARDS - provider-hosted card linking, never card data.
//
// ULTRON never sees, transmits or stores a card number, CVV, PIN or banking
// password. There is no field for one anywhere in this file, the database or the
// interface. Linking happens on the card provider's own page; the provider
// returns a session identifier, and ULTRON asks the provider (server to server)
// for the approved masked facts: brand, last four digits, expiry, currency and,
// where the provider supplies it, an available balance.
//
// A provider is configured with an explicit contract:
//   ULTRON_CARDS_PROVIDER          display name, e.g. "Stripe Issuing"
//   ULTRON_CARDS_LINK_ENDPOINT     POST -> { url, sessionId }
//   ULTRON_CARDS_SESSION_ENDPOINT  GET  ?session=<id> -> the masked facts
//   ULTRON_CARDS_API_KEY           server-side key for the two calls above
//
// With none of that set, linking is reported as unavailable. ULTRON does not
// invent a card, a balance or a provider to fill the gap.

import { all, get, run, id, now } from './db.mjs';
import { log } from './logging.mjs';

const BRANDS = {
  visa: { label: 'Visa', digits: 16 },
  mastercard: { label: 'Mastercard', digits: 16 },
  amex: { label: 'American Express', digits: 15 },
};

function bad(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function config() {
  return {
    provider: String(process.env.ULTRON_CARDS_PROVIDER || '').trim(),
    linkEndpoint: String(process.env.ULTRON_CARDS_LINK_ENDPOINT || '').trim(),
    sessionEndpoint: String(process.env.ULTRON_CARDS_SESSION_ENDPOINT || '').trim(),
    apiKey: String(process.env.ULTRON_CARDS_API_KEY || '').trim(),
  };
}

export function providerStatus() {
  const current = config();
  const missing = [];
  if (!current.provider) missing.push('ULTRON_CARDS_PROVIDER');
  if (!current.linkEndpoint) missing.push('ULTRON_CARDS_LINK_ENDPOINT');
  if (!current.sessionEndpoint) missing.push('ULTRON_CARDS_SESSION_ENDPOINT');
  if (!current.apiKey) missing.push('ULTRON_CARDS_API_KEY');
  return {
    configured: missing.length === 0,
    provider: current.provider || null,
    missing,
    note: missing.length
      ? 'No card provider is connected. ULTRON will not collect a card number itself; linking needs a provider-hosted flow.'
      : 'Card linking uses the configured provider’s hosted page. Only masked, provider-approved facts are stored.',
  };
}

function formatBrand(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'visa') return 'visa';
  if (value === 'mastercard' || value === 'master card' || value === 'mc') return 'mastercard';
  if (value === 'amex' || value === 'american express' || value === 'americanexpress') return 'amex';
  return null;
}

async function callJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10_000) });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { ok: response.ok, status: response.status, json, text };
}

export async function startLink({ userId }) {
  const current = config();
  if (!providerStatus().configured) {
    throw bad(
      501,
      'CARD_PROVIDER_UNAVAILABLE',
      'No provider-hosted card linking is configured, so no card can be linked. ULTRON will not ask for a card number directly. An administrator must set the card provider variables named in the Finance page.'
    );
  }
  let result;
  try {
    result = await callJson(current.linkEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${current.apiKey}` },
      body: JSON.stringify({ userRef: userId, purpose: 'ultron-card-link' }),
    });
  } catch (error) {
    throw bad(502, 'CARD_PROVIDER_UNREACHABLE', `The card provider could not be reached (${error.message}). Nothing was linked.`);
  }
  if (!result.ok || !result.json?.url || !result.json?.sessionId) {
    throw bad(502, 'CARD_PROVIDER_REFUSED', `The card provider did not start a linking session (HTTP ${result.status}). Nothing was linked.`);
  }
  const url = String(result.json.url);
  if (!/^https:\/\//i.test(url)) {
    throw bad(502, 'CARD_PROVIDER_INSECURE', 'The card provider returned a non-HTTPS linking page, which is refused.');
  }
  return {
    url,
    sessionId: String(result.json.sessionId).slice(0, 200),
    provider: current.provider,
    note: 'Complete the linking on the provider’s page. ULTRON never receives your card number.',
  };
}

function moneyFacts(session) {
  const brand = formatBrand(session.brand);
  if (!brand) throw bad(502, 'CARD_BRAND_UNKNOWN', 'The provider returned a card brand ULTRON does not display. Nothing was stored.');
  const last4 = String(session.last4 || '').replace(/\D/g, '');
  if (!/^\d{4}$/.test(last4)) throw bad(502, 'CARD_DETAILS_INVALID', 'The provider did not return a valid masked card identifier. Nothing was stored.');
  const balance = session.availableBalance;
  const hasBalance = Number.isFinite(Number(balance));
  return {
    brand,
    last4,
    expMonth: Number.isFinite(Number(session.expMonth)) ? Number(session.expMonth) : null,
    expYear: Number.isFinite(Number(session.expYear)) ? Number(session.expYear) : null,
    currency: /^[A-Za-z]{3}$/.test(String(session.currency || '')) ? String(session.currency).toUpperCase() : null,
    balanceCents: hasBalance ? Math.round(Number(balance)) : null,
    balanceVerifiedAt: hasBalance ? now() : null,
    accountRef: typeof session.accountRef === 'string' ? session.accountRef.slice(0, 120) : null,
  };
}

export async function completeLink({ userId, sessionId }) {
  const current = config();
  if (!providerStatus().configured) {
    throw bad(501, 'CARD_PROVIDER_UNAVAILABLE', 'No card provider is configured.');
  }
  const reference = String(sessionId || '').trim();
  if (!reference) throw bad(400, 'MISSING_SESSION', 'The provider session is missing. Start the link again.');

  const endpoint = new URL(current.sessionEndpoint);
  endpoint.searchParams.set('session', reference);
  let result;
  try {
    result = await callJson(endpoint.toString(), {
      headers: { accept: 'application/json', authorization: `Bearer ${current.apiKey}` },
    });
  } catch (error) {
    throw bad(502, 'CARD_PROVIDER_UNREACHABLE', `The card provider could not be reached (${error.message}). Nothing was stored.`);
  }
  if (!result.ok || !result.json) {
    throw bad(502, 'CARD_SESSION_NOT_READY', `The provider has not confirmed that card link (HTTP ${result.status}). Nothing was stored.`);
  }

  const facts = moneyFacts(result.json);
  const cardId = id('crd');
  const at = now();
  run(
    `INSERT INTO payment_cards
       (id, user_id, provider, brand, last4, exp_month, exp_year, currency, balance_cents, balance_verified_at, session_ref, account_ref, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?)`,
    cardId, userId, current.provider, facts.brand, facts.last4, facts.expMonth, facts.expYear,
    facts.currency, facts.balanceCents, facts.balanceVerifiedAt, reference, facts.accountRef, at, at
  );
  db_audit('card.linked', userId, facts.brand);
  log.info('cards.linked', { userId, brand: facts.brand, provider: current.provider });
  return getCard(userId, cardId);
}

function db_audit(action, userId, subject) {
  // Import lazily to keep this module free of a cycle with db helpers at load.
  try {
    run(
      'INSERT INTO audit_log (id, user_id, action, subject, meta, ip, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)',
      id('aud'), userId, action, subject, null, now()
    );
  } catch { /* the caller still gets its result */ }
}

export function cardView(row) {
  if (!row) return null;
  const brand = BRANDS[row.brand] || { label: row.brand };
  return {
    id: row.id,
    provider: row.provider,
    brand: row.brand,
    brandLabel: brand.label,
    last4: row.last4,
    masked: `•••• ${row.last4}`,
    expMonth: row.exp_month,
    expYear: row.exp_year,
    currency: row.currency,
    balanceCents: row.balance_cents,
    balanceVerifiedAt: row.balance_verified_at,
    status: row.status,
    origin: 'provider',
    verified: Boolean(row.balance_verified_at) || row.status === 'connected',
    createdAt: row.created_at,
  };
}

function getCard(userId, cardId) {
  return cardView(get('SELECT * FROM payment_cards WHERE id = ? AND user_id = ?', cardId, userId));
}

export function listCards(userId) {
  return all('SELECT * FROM payment_cards WHERE user_id = ? ORDER BY created_at DESC', userId).map(cardView);
}

export function deleteCard(userId, cardId) {
  const row = get('SELECT id FROM payment_cards WHERE id = ? AND user_id = ?', cardId, userId);
  if (!row) return false;
  run('DELETE FROM payment_cards WHERE id = ?', row.id);
  return true;
}

export function summary(userId) {
  const cards = listCards(userId);
  const status = providerStatus();
  return {
    cards: cards.length,
    brands: [...new Set(cards.map((card) => card.brandLabel))],
    provider: status.provider,
    cardLinkingAvailable: status.configured,
    note: status.configured
      ? 'Card facts come from the connected provider. ULTRON cannot move money and holds no card number.'
      : 'No card provider is connected. Add Card explains what must be configured; no card details are collected here.',
  };
}
