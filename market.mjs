// MARKET - market information, or an honest disconnected state.
//
// Prices are never generated: every figure below is copied from a provider response,
// with that provider's timestamp. Nothing is delayed into looking live, and no
// transaction can be placed from this server.
//
// Two built-in sources exist, both reading only what the provider returns:
//   * Finnhub (used when a FINNHUB_API_KEY is configured, in the environment or as
//     the VAULT system secret of that name) for equity quotes on the watchlist;
//   * CoinGecko (ULTRON_MARKET_CRYPTO=1) for BTC/ETH/SOL prices and 24h history.
// A richer provider can be supplied through ULTRON_MARKET_FEED_URL, which must
// return JSON shaped as:
//   {
//     quotes: [{ symbol, price, currency, asOf, delayed, source,
//                history: [{ at, price }] }],
//     portfolio: { currency, cash, asOf, verified,
//                  positions: [{ symbol, quantity, costBasis, marketValue }] }
//   }
// Every field is optional except quotes[].symbol. ULTRON shows only what the
// provider supplied and marks anything it computed as computed.
//
// Trading itself: there is no order route. Not a disabled one - none exists.
// Start Trading opens a workspace that states whether it is viewing, simulating
// or connected live, and refuses to imply execution.

import { log } from './logging.mjs';
import { getSystemSecret, hasSystemSecret } from './vault.mjs';

const CACHE_MS = 60 * 1000;

let cache = { key: null, at: 0, value: null };

// ---------------------------------------------------------------- built-in crypto source
//
// Optional and opt-in (ULTRON_MARKET_CRYPTO=1). It reads CoinGecko's public API for
// BTC, ETH and SOL: prices and 24h history, both with the provider's own timestamps.
// It is crypto only. Equities, balances and portfolios still need a licensed feed via
// ULTRON_MARKET_FEED_URL. Nothing here is estimated, interpolated or re-timed.
const CRYPTO_ASSETS = [
  { symbol: 'BTC', id: 'bitcoin', name: 'Bitcoin' },
  { symbol: 'ETH', id: 'ethereum', name: 'Ethereum' },
  { symbol: 'SOL', id: 'solana', name: 'Solana' },
];

function cryptoEnabled() {
  return /^(1|on|true|yes)$/i.test(String(process.env.ULTRON_MARKET_CRYPTO || '').trim());
}

function cryptoBase() {
  return String(process.env.ULTRON_MARKET_CRYPTO_URL || 'https://api.coingecko.com/api/v3').replace(/\/+$/, '');
}

async function cryptoQuote(asset) {
  const url = `${cryptoBase()}/coins/${asset.id}/market_chart?vs_currency=usd&days=1`;
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`CoinGecko returned HTTP ${response.status} for ${asset.symbol}`);
  const body = await response.json();
  const raw = Array.isArray(body?.prices) ? body.prices : [];
  const points = raw
    .map((point) => ({
      at: Array.isArray(point) && Number.isFinite(Number(point[0])) ? new Date(Number(point[0])).toISOString() : null,
      price: Array.isArray(point) && Number.isFinite(Number(point[1])) ? Number(point[1]) : null,
    }))
    .filter((point) => point.at && point.price !== null);
  if (!points.length) throw new Error(`CoinGecko supplied no price for ${asset.symbol}`);
  const last = points[points.length - 1];
  // Keep the chart readable: every 5th point, always including the newest.
  const history = points.filter((_, index) => index % 5 === 0 || index === points.length - 1).slice(-160);
  return {
    symbol: asset.symbol,
    name: asset.name,
    price: last.price,
    currency: 'USD',
    asOf: last.at,
    delayed: false,
    source: 'CoinGecko public API',
    history: history.length >= 2 ? history : null,
  };
}

async function cryptoSnapshot(watchlist) {
  const results = await Promise.allSettled(CRYPTO_ASSETS.map((asset) => cryptoQuote(asset)));
  const quotes = results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason.message);
  if (!quotes.length) {
    return {
      ...disconnected('The crypto price source could not be read, so no prices are shown.'),
      state: 'failed',
      provider: cryptoBase(),
      error: failures[0] || 'no usable quotes',
      watchlist,
    };
  }
  const newest = quotes.reduce((latest, quote) => (quote.asOf > latest ? quote.asOf : latest), quotes[0].asOf);
  const value = {
    service: 'Trading',
    connected: true,
    state: 'live',
    scope: 'crypto',
    provider: 'CoinGecko public API',
    quotes,
    portfolio: null,
    asOf: newest,
    message: 'Live crypto quotes and 24-hour history from CoinGecko\'s public API. Each price carries the provider\'s own timestamp.',
    requiredConfiguration: 'Crypto only. Set ULTRON_MARKET_FEED_URL to a licensed JSON source for equities, balances and portfolios.',
    note: 'No price, balance or order is fabricated. Trading actions are not implemented and cannot be triggered from this interface.',
    historyProvided: quotes.some((quote) => quote.history),
    incomplete: failures.length ? failures : null,
  };
  return { ...value, watchlist };
}

// ---------------------------------------------------------------- built-in Finnhub source
//
// Finnhub's free plan answers /quote with the last price, the day's open, high, low,
// previous close and the exchange timestamp. It does NOT include candle history: the
// same key is refused on /stock/candle ("You don't have access to this resource"),
// so no equity chart is drawn and no series is invented to fill the gap. Portfolio
// balances are not part of the free plan either and stay null.
const FINNHUB_SECRET_NAME = 'FINNHUB_API_KEY';
const FINNHUB_DEFAULT_SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'SPY'];
const FINNHUB_MAX_SYMBOLS = 10;

function finnhubKey() {
  const fromEnv = String(process.env.FINNHUB_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const stored = getSystemSecret(FINNHUB_SECRET_NAME, { reason: 'market_provider_key' });
    return stored ? String(stored).trim() || null : null;
  } catch (error) {
    log.warn('market.finnhub_secret_failed', { error: error.message });
    return null;
  }
}

function finnhubBase() {
  return String(process.env.ULTRON_FINNHUB_URL || 'https://finnhub.io/api/v1').replace(/\/+$/, '');
}

// The watchlist decides which symbols are quoted. Without one, a small set of large
// US listings is used so the page has something real to show. Crypto symbols on the
// watchlist belong to the crypto source, not to Finnhub.
function finnhubSymbols(watchlist) {
  const crypto = new Set(CRYPTO_ASSETS.map((asset) => asset.symbol));
  const listed = (Array.isArray(watchlist) ? watchlist : [])
    .map((item) => String(item?.symbol || '').trim().toUpperCase())
    .filter((symbol) => symbol && !crypto.has(symbol));
  const symbols = listed.length ? listed : FINNHUB_DEFAULT_SYMBOLS;
  return [...new Set(symbols)].slice(0, FINNHUB_MAX_SYMBOLS);
}

async function finnhubJson(pathname, key) {
  const separator = pathname.includes('?') ? '&' : '?';
  const response = await fetch(`${finnhubBase()}${pathname}${separator}token=${encodeURIComponent(key)}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Finnhub returned HTTP ${response.status}`);
  const body = await response.json();
  if (body && typeof body.error === 'string') throw new Error(`Finnhub: ${body.error}`);
  return body;
}

function finnhubNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

async function finnhubQuote(symbol, key) {
  const body = await finnhubJson(`/quote?symbol=${encodeURIComponent(symbol)}`, key);
  const price = finnhubNumber(body?.c);
  // Finnhub answers 0 for a symbol it does not know. That is not a price.
  if (price === null || price <= 0) return null;
  // Currency and company name come from the profile endpoint; if it is unavailable the
  // quote is still shown, with no currency claimed.
  let profile = null;
  try {
    profile = await finnhubJson(`/stock/profile2?symbol=${encodeURIComponent(symbol)}`, key);
  } catch { /* currency and name are optional */ }
  const currency = /^[A-Za-z]{3}$/.test(String(profile?.currency || '')) ? String(profile.currency).toUpperCase() : null;
  const stamp = finnhubNumber(body?.t);
  return {
    symbol,
    name: typeof profile?.name === 'string' ? profile.name : null,
    price,
    currency,
    asOf: stamp && stamp > 0 ? new Date(stamp * 1000).toISOString() : null,
    // Finnhub's quote endpoint does not mark a delay; the timestamp above is the
    // exchange's own and may be the previous session's close outside market hours.
    delayed: null,
    source: 'Finnhub /quote',
    session: {
      open: finnhubNumber(body?.o),
      high: finnhubNumber(body?.h),
      low: finnhubNumber(body?.l),
      previousClose: finnhubNumber(body?.pc),
      change: finnhubNumber(body?.d),
      changePercent: finnhubNumber(body?.dp),
    },
    history: null,
  };
}

async function finnhubSession(key) {
  try {
    const body = await finnhubJson('/stock/market-status?exchange=US', key);
    return {
      exchange: typeof body?.exchange === 'string' ? body.exchange : null,
      isOpen: body?.isOpen === true,
      session: typeof body?.session === 'string' ? body.session : null,
      asOf: finnhubNumber(body?.t) ? new Date(Number(body.t) * 1000).toISOString() : null,
    };
  } catch {
    return null;
  }
}

async function finnhubSnapshot(watchlist, key) {
  const symbols = finnhubSymbols(watchlist);
  const results = await Promise.allSettled(symbols.map((symbol) => finnhubQuote(symbol, key)));
  const quotes = results.filter((result) => result.status === 'fulfilled' && result.value).map((result) => result.value);
  const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason.message);
  const empty = symbols.filter((symbol, index) => results[index].status === 'fulfilled' && !results[index].value);

  // Alpha Vantage fills the chart gap Finnhub's free plan leaves: daily history,
  // fetched in the background so this response stays fast. Quotes are returned now;
  // charts attach on the next load once the background fetch has completed.
  const avKeyPresent = avKey();
  if (avKeyPresent) ensureAvHistory(quotes.map((quote) => quote.symbol), avKeyPresent);
  const enrichedQuotes = avKeyPresent ? attachAvHistory(quotes) : quotes;

  let cryptoQuotes = [];
  if (cryptoEnabled()) {
    const crypto = await Promise.allSettled(CRYPTO_ASSETS.map((asset) => cryptoQuote(asset)));
    cryptoQuotes = crypto.filter((result) => result.status === 'fulfilled').map((result) => result.value);
    for (const result of crypto.filter((entry) => entry.status === 'rejected')) failures.push(result.reason.message);
  }

  const all = [...enrichedQuotes, ...cryptoQuotes];
  if (!all.length) {
    return {
      ...disconnected('The configured market sources returned no usable quote, so no price is shown.'),
      state: 'failed',
      provider: 'Finnhub',
      error: failures[0] || empty[0] || 'no usable quotes',
      watchlist,
    };
  }

  const newest = all.reduce((latest, quote) => (quote.asOf && quote.asOf > latest ? quote.asOf : latest), all[0].asOf || '');
  const session = await finnhubSession(key);
  const scope = quotes.length && cryptoQuotes.length ? 'mixed' : quotes.length ? 'equities' : 'crypto';
  const value = {
    service: 'Trading',
    connected: true,
    state: 'live',
    scope,
    provider: cryptoQuotes.length ? 'Finnhub + CoinGecko' : 'Finnhub',
    quotes: all,
    portfolio: null,
    asOf: newest || null,
    session,
    message: `Live quotes from Finnhub: last price, the day's open/high/low and previous close, each carrying the exchange timestamp.${cryptoQuotes.length ? " BTC/ETH/SOL prices and 24-hour history come from CoinGecko's public API." : ''}${avKeyPresent ? ' Daily history for the stock cards comes from Alpha Vantage in the background.' : ''} Finnhub does not flag these quotes as delayed, and outside market hours the timestamp can be the previous close.`,
    requiredConfiguration: `Finnhub's free plan does not include candle history or portfolio balances, so no equity chart is drawn.${cryptoQuotes.length ? '' : ' Set ULTRON_MARKET_CRYPTO=1 for BTC/ETH/SOL history from CoinGecko.'} Point ULTRON_MARKET_FEED_URL at a licensed JSON source for your own history and positions.`,
    note: 'No price, balance or order is fabricated. Trading actions are not implemented and cannot be triggered from this interface.',
    historyProvided: all.some((quote) => quote.history),
    incomplete: [...failures, ...empty.map((symbol) => `${symbol}: Finnhub supplied no usable price`)].length
      ? [...failures, ...empty.map((symbol) => `${symbol}: Finnhub supplied no usable price`)]
      : null,
  };
  return { ...value, watchlist };
}

// Which market sources this server can currently read. Names only; no key is returned.
export function providerStatus() {
  const envKey = String(process.env.FINNHUB_API_KEY || '').trim();
  let stored = false;
  try { stored = hasSystemSecret(FINNHUB_SECRET_NAME); } catch { /* vault not migrated yet */ }
  const avEnv = String(process.env.ALPHAVANTAGE_API_KEY || process.env.ALPHA_VANTAGE_API_KEY || '').trim();
  let avStored = false;
  try { avStored = hasSystemSecret(AV_SECRET_NAME); } catch { /* vault not migrated yet */ }
  return {
    finnhub: Boolean(envKey || stored),
    finnhubSource: envKey
      ? 'environment variable FINNHUB_API_KEY'
      : stored ? 'VAULT system secret FINNHUB_API_KEY' : null,
    alphavantage: Boolean(avEnv || avStored),
    alphavantageSource: avEnv
      ? 'environment variable ALPHAVANTAGE_API_KEY'
      : avStored ? 'VAULT system secret ALPHAVANTAGE_API_KEY' : null,
    crypto: cryptoEnabled(),
    feedConfigured: Boolean(feedUrl()),
  };
}

// ---------------------------------------------------------------- built-in Alpha Vantage source
//
// Alpha Vantage's free tier is 25 calls a day and 5 a minute. A single
// TIME_SERIES_DAILY call returns ~100 trading days of OHLCV, so one call per
// symbol gives both a (delayed, end-of-day) price and a chart series. Because of
// those limits it is used for daily history and, when no faster source is
// configured, as the quote source itself. Nothing here is live-tick data and the
// message says so.
const AV_SECRET_NAME = 'ALPHAVANTAGE_API_KEY';
const AV_DEFAULT_SYMBOLS = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'SPY'];
const AV_MAX_SYMBOLS = 5;
const AV_HISTORY_TTL_MS = 6 * 60 * 60 * 1000;

let avHistoryCache = { at: 0, value: new Map(), running: false };

function avKey() {
  const fromEnv = String(process.env.ALPHAVANTAGE_API_KEY || process.env.ALPHA_VANTAGE_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const stored = getSystemSecret(AV_SECRET_NAME, { reason: 'market_provider_key' });
    return stored ? String(stored).trim() || null : null;
  } catch (error) {
    log.warn('market.alphavantage_secret_failed', { error: error.message });
    return null;
  }
}

function avBase() {
  return String(process.env.ULTRON_ALPHAVANTAGE_URL || 'https://www.alphavantage.co/query').replace(/\/+$/, '');
}

function avSymbols(watchlist) {
  const crypto = new Set(CRYPTO_ASSETS.map((asset) => asset.symbol));
  const listed = (Array.isArray(watchlist) ? watchlist : [])
    .map((item) => String(item?.symbol || '').trim().toUpperCase())
    .filter((symbol) => symbol && !crypto.has(symbol));
  const symbols = listed.length ? listed : AV_DEFAULT_SYMBOLS;
  return [...new Set(symbols)].slice(0, AV_MAX_SYMBOLS);
}

// Alpha Vantage answers a rate-limit or error as a 200 with an "Information",
// "Note" or "Error Message" field instead of the data. Treat any of those as
// "not available" rather than parsing a phantom series.
function avParseDaily(body) {
  if (!body || typeof body !== 'object') return null;
  if (body['Error Message'] || body.Information || body.Note) return null;
  const series = body['Time Series (Daily)'];
  if (!series || typeof series !== 'object') return null;
  const points = Object.keys(series)
    .sort()
    .map((date) => {
      const row = series[date];
      const close = Number(row?.['4. close']);
      if (!Number.isFinite(close)) return null;
      return { at: `${date}T00:00:00.000Z`, price: close };
    })
    .filter(Boolean);
  return points.length >= 2 ? points.slice(-60) : null;
}

async function avDaily(symbol, key) {
  try {
    const response = await fetch(
      `${avBase()}?function=TIME_SERIES_DAILY&symbol=${encodeURIComponent(symbol)}&outputsize=compact&apikey=${encodeURIComponent(key)}`,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) }
    );
    if (!response.ok) return null;
    const body = await response.json();
    return avParseDaily(body);
  } catch (error) {
    log.warn('market.alphavantage_failed', { symbol, error: error.message });
    return null;
  }
}

// Returns cached history for the requested symbols, kicking off a background
// fetch for any that are missing or stale. The caller never blocks on the fetch.
function ensureAvHistory(symbols, key) {
  if (!key) return;
  const now = Date.now();
  const cacheStale = now - avHistoryCache.at > AV_HISTORY_TTL_MS;
  const missing = symbols.filter((symbol) => !avHistoryCache.value.has(symbol));
  if (!cacheStale && missing.length === 0) return;
  if (avHistoryCache.running) return;
  avHistoryCache.running = true;
  (async () => {
    try {
      if (cacheStale) avHistoryCache.value = new Map();
      const targets = cacheStale ? symbols : missing;
      for (const symbol of targets) {
        const history = await avDaily(symbol, key);
        if (history) avHistoryCache.value.set(symbol, history);
        // Alpha Vantage allows 5 calls a minute on the free tier.
        await new Promise((resolve) => setTimeout(resolve, 1300));
      }
      avHistoryCache.at = Date.now();
    } catch (error) {
      log.warn('market.alphavantage_background_failed', { error: error.message });
    } finally {
      avHistoryCache.running = false;
    }
  })();
}

function attachAvHistory(quotes) {
  if (!avHistoryCache.value.size) return quotes;
  return quotes.map((quote) => {
    if (quote.history) return quote;
    const history = avHistoryCache.value.get(quote.symbol);
    return history ? { ...quote, history } : quote;
  });
}

async function alphaVantageSnapshot(watchlist, key) {
  const symbols = avSymbols(watchlist);
  const quotes = [];
  const failures = [];
  for (const symbol of symbols) {
    const history = await avDaily(symbol, key);
    if (history && history.length) {
      const last = history[history.length - 1];
      quotes.push({
        symbol,
        name: null,
        price: last.price,
        currency: 'USD',
        asOf: last.at,
        delayed: null,
        source: 'Alpha Vantage TIME_SERIES_DAILY',
        session: null,
        history,
      });
    } else {
      failures.push(`${symbol}: Alpha Vantage supplied no usable series`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1300));
  }
  if (!quotes.length) {
    return {
      ...disconnected('The Alpha Vantage source returned no usable series, so no price is shown.'),
      state: 'failed',
      provider: 'Alpha Vantage',
      error: failures[0] || 'no usable quotes',
      watchlist,
    };
  }
  const newest = quotes.reduce((latest, quote) => (quote.asOf > latest ? quote.asOf : latest), quotes[0].asOf);
  const value = {
    service: 'Trading',
    connected: true,
    state: 'live',
    scope: 'equities',
    provider: 'Alpha Vantage',
    quotes,
    portfolio: null,
    asOf: newest,
    message: 'Prices and ~100 trading days of history from Alpha Vantage. The free tier returns the last trading day\'s close, delayed, not a live tick. No portfolio or order capability exists.',
    requiredConfiguration: 'Alpha Vantage free tier is 25 calls a day and 5 a minute; with several symbols on the watchlist the chart refreshes slowly. Set ULTRON_MARKET_FEED_URL for a licensed source with live ticks and positions.',
    note: 'No price, balance or order is fabricated. Trading actions are not implemented and cannot be triggered from this interface.',
    historyProvided: true,
    incomplete: failures.length ? failures : null,
  };
  return { ...value, watchlist };
}

function feedUrl() {
  return String(process.env.ULTRON_MARKET_FEED_URL || '').trim();
}

function botConfig() {
  return {
    endpoint: String(process.env.ULTRON_TRADING_BOT_ENDPOINT || '').trim(),
    key: String(process.env.ULTRON_TRADING_BOT_KEY || '').trim(),
  };
}

function liveConfig() {
  return {
    provider: String(process.env.ULTRON_TRADING_PROVIDER || '').trim(),
    liveEnabled: String(process.env.ULTRON_TRADING_LIVE || '') === '1',
  };
}

function disconnected(reason) {
  return {
    service: 'Trading',
    connected: false,
    state: 'unavailable',
    provider: null,
    quotes: [],
    portfolio: null,
    asOf: null,
    message: reason,
    requiredConfiguration: 'Add a Finnhub API key on Status, set ULTRON_MARKET_CRYPTO=1 for crypto, or set ULTRON_MARKET_FEED_URL to a JSON quote source you are licensed to use.',
    note: 'No price, balance or order is fabricated. Trading actions are not implemented and cannot be triggered from this interface.',
  };
}

function normaliseHistory(raw) {
  if (!Array.isArray(raw)) return null;
  const points = raw
    .map((point) => ({
      at: typeof point?.at === 'string' ? point.at : null,
      price: Number.isFinite(Number(point?.price)) ? Number(point.price) : null,
    }))
    .filter((point) => point.at && point.price !== null)
    .slice(-240);
  return points.length >= 2 ? points : null;
}

function normalisePortfolio(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const positions = Array.isArray(raw.positions)
    ? raw.positions
      .filter((position) => position && typeof position.symbol === 'string')
      .map((position) => {
        const costBasis = Number.isFinite(Number(position.costBasis)) ? Number(position.costBasis) : null;
        const marketValue = Number.isFinite(Number(position.marketValue)) ? Number(position.marketValue) : null;
        return {
          symbol: String(position.symbol).toUpperCase(),
          quantity: Number.isFinite(Number(position.quantity)) ? Number(position.quantity) : null,
          costBasis,
          marketValue,
          // Only a subtraction of two provider-supplied numbers, and labelled so.
          unrealised: costBasis !== null && marketValue !== null ? marketValue - costBasis : null,
        };
      })
    : [];
  return {
    currency: /^[A-Za-z]{3}$/.test(String(raw.currency || '')) ? String(raw.currency).toUpperCase() : null,
    cash: Number.isFinite(Number(raw.cash)) ? Number(raw.cash) : null,
    asOf: typeof raw.asOf === 'string' ? raw.asOf : null,
    verified: raw.verified === true,
    positions,
    note: 'Portfolio figures are supplied by the provider. ULTRON computed only the difference between cost basis and market value, where both were given.',
  };
}

export async function marketSnapshot(watchlist = [], { force = false } = {}) {
  const url = feedUrl();
  // The cached snapshot is keyed by source and symbols, so one account's watchlist
  // never decides what another account sees.
  const key = url
    ? `feed:${url}`
    : `finnhub:${finnhubSymbols(watchlist).join(',')}:${cryptoEnabled() ? 'crypto' : 'none'}`;
  if (!force && cache.value && cache.key === key && Date.now() - cache.at < CACHE_MS) {
    const cached = { ...cache.value, watchlist };
    if (Array.isArray(cached.quotes)) cached.quotes = attachAvHistory(cached.quotes);
    return cached;
  }

  if (!url) {
    const providerKey = finnhubKey();
    if (providerKey) {
      try {
        const value = await finnhubSnapshot(watchlist, providerKey);
        cache = { key, at: Date.now(), value: { ...value, watchlist: undefined } };
        return value;
      } catch (error) {
        log.warn('market.finnhub_failed', { error: error.message });
        return {
          ...disconnected('The Finnhub quote source could not be read, so no prices are shown.'),
          state: 'failed',
          provider: finnhubBase(),
          error: error.message,
          watchlist,
        };
      }
    }
    const avOnlyKey = avKey();
    if (avOnlyKey) {
      try {
        const value = await alphaVantageSnapshot(watchlist, avOnlyKey);
        cache = { key, at: Date.now(), value: { ...value, watchlist: undefined } };
        return value;
      } catch (error) {
        log.warn('market.alphavantage_failed', { error: error.message });
        return {
          ...disconnected('The Alpha Vantage source could not be read, so no prices are shown.'),
          state: 'failed',
          provider: avBase(),
          error: error.message,
          watchlist,
        };
      }
    }
    if (!cryptoEnabled()) {
      return { ...disconnected('No market-data provider is connected. Prices, balances and charts are unavailable.'), watchlist };
    }
    try {
      const value = await cryptoSnapshot(watchlist);
      cache = { key, at: Date.now(), value: { ...value, watchlist: undefined } };
      return value;
    } catch (error) {
      log.warn('market.crypto_failed', { error: error.message });
      return {
        ...disconnected('The crypto price source could not be read, so no prices are shown.'),
        state: 'failed',
        provider: cryptoBase(),
        error: error.message,
        watchlist,
      };
    }
  }

  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`provider returned HTTP ${response.status}`);
    const body = await response.json();
    const quotes = (Array.isArray(body?.quotes) ? body.quotes : [])
      .filter((quote) => quote && typeof quote.symbol === 'string')
      .map((quote) => ({
        symbol: String(quote.symbol).toUpperCase(),
        price: Number.isFinite(Number(quote.price)) ? Number(quote.price) : null,
        currency: typeof quote.currency === 'string' ? quote.currency.toUpperCase() : null,
        asOf: typeof quote.asOf === 'string' ? quote.asOf : null,
        delayed: quote.delayed === true,
        source: typeof quote.source === 'string' ? quote.source : url,
        history: normaliseHistory(quote.history),
      }));

    if (!quotes.length) throw new Error('the provider returned no usable quotes');

    const value = {
      service: 'Trading',
      connected: true,
      state: quotes.every((quote) => quote.delayed) ? 'delayed' : 'live',
      provider: url,
      quotes,
      portfolio: normalisePortfolio(body?.portfolio),
      asOf: new Date().toISOString(),
      message: 'Prices come from the configured provider. Check each quote\'s delayed flag and timestamp before relying on it.',
      note: 'No order can be placed from ULTRON. Trading is not implemented.',
      historyProvided: quotes.some((quote) => quote.history),
    };
    cache = { key, at: Date.now(), value: { ...value, watchlist: undefined } };
    return { ...value, watchlist };
  } catch (error) {
    log.warn('market.fetch_failed', { error: error.message });
    return {
      ...disconnected('The configured market feed could not be read, so no prices are shown.'),
      state: 'failed',
      provider: url,
      error: error.message,
      watchlist,
    };
  }
}

// ---------------------------------------------------------------- trade bot status

export function botStatus() {
  const config = botConfig();
  return {
    service: 'Trade bot',
    state: config.endpoint ? 'configured' : 'not_connected',
    running: false,
    connected: false,
    endpointConfigured: Boolean(config.endpoint),
    strategy: null,
    permissions: {
      canPlaceOrders: false,
      note: 'ULTRON has no order route at all, so no bot - local or remote - can trade through it.',
    },
    requirements: [
      'A broker or exchange API that permits automated orders.',
      'An explicit, revocable mandate from you, recorded with AEGIS.',
      'Eligibility checks required by the provider and your jurisdiction.',
      'A kill switch and a maximum loss limit, neither of which exists yet.',
    ],
    note: config.endpoint
      ? 'A bot endpoint is configured but its runtime state has not been read, so it is not reported as running.'
      : 'No trading bot is configured and none is running. The configuration screen is not a bot.',
  };
}

// Optionally asks a configured bot endpoint for its real state. A failure is
// reported as unreachable, never as running.
export async function readRemoteBotStatus() {
  const config = botConfig();
  if (!config.endpoint) return botStatus();
  try {
    const response = await fetch(config.endpoint, {
      headers: {
        accept: 'application/json',
        ...(config.key ? { authorization: `Bearer ${config.key}` } : {}),
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    const running = body?.running === true;
    return {
      ...botStatus(),
      state: running ? 'running_remote' : 'stopped_remote',
      running,
      connected: body?.connected === true,
      strategy: typeof body?.strategy === 'string' ? body.strategy.slice(0, 120) : null,
      note: running
        ? 'The configured bot endpoint reports that it is running. It still cannot place orders through ULTRON.'
        : 'The configured bot endpoint reports that it is not running.',
    };
  } catch (error) {
    return {
      ...botStatus(),
      state: 'unreachable',
      error: error.message,
      note: 'The configured bot endpoint could not be read, so its state is unknown. It is not reported as running.',
    };
  }
}

// ---------------------------------------------------------------- environment

export function environment({ connected = false } = {}) {
  const config = liveConfig();
  const liveAvailable = Boolean(connected && config.provider && config.liveEnabled);
  return {
    mode: liveAvailable ? 'live' : 'view_only',
    simulator: {
      available: true,
      placesOrders: false,
      note: 'A paper workspace records your decisions and nothing else. No simulated fill is invented and no order leaves this server.',
    },
    live: {
      available: liveAvailable,
      provider: config.provider || null,
      reason: liveAvailable
        ? 'A live provider is configured. Order execution is still not implemented in this build.'
        : 'Live trading is unavailable: no authorised broker is connected, no eligibility check has run, and this build has no order route.',
    },
    requirements: [
      'Account holder authorisation and provider eligibility for your jurisdiction.',
      'A signed trading mandate with limits, expiry and a kill switch.',
      'AEGIS approval recorded for every order intent.',
      'A provider that exposes an order API with idempotency keys.',
    ],
    note: 'Pressing Start Trading never places an order. It opens this workspace and records that you acknowledged the mode.',
  };
}

export function resetMarketCache() {
  cache = { key: null, at: 0, value: null };
}

// ---------------------------------------------------------------- chart helper

// A tiny, honest chart model: min/max from the supplied points only. Used by the
// browser and by the verifier, so the same maths decides what is drawn.
export function chartModel(history) {
  if (!Array.isArray(history) || history.length < 2) {
    return { available: false, reason: 'No historical series was supplied by the provider.' };
  }
  const prices = history.map((point) => Number(point.price)).filter((price) => Number.isFinite(price));
  if (prices.length < 2) return { available: false, reason: 'The supplied series had fewer than two usable prices.' };
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min || 1;
  return {
    available: true,
    points: history.map((point, index) => ({
      x: index / (history.length - 1),
      y: (Number(point.price) - min) / span,
      at: point.at,
      price: Number(point.price),
    })),
    min,
    max,
    first: prices[0],
    last: prices[prices.length - 1],
    change: prices[prices.length - 1] - prices[0],
    changeRatio: prices[0] ? (prices[prices.length - 1] - prices[0]) / prices[0] : null,
    note: 'Drawn only from the provider-supplied series. No interpolation or forecast.',
  };
}
