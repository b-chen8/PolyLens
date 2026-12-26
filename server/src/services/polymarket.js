const axios = require('axios');

const GAMMA_BASE = 'https://gamma-api.polymarket.com';
const CLOB_BASE = 'https://clob.polymarket.com';

// Build shared Axios instances
const gammaClient = axios.create({
  baseURL: GAMMA_BASE,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});

const clobClient = axios.create({
  baseURL: CLOB_BASE,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});

// Public trade history (CLOB /trades now requires authentication)
const dataClient = axios.create({
  baseURL: 'https://data-api.polymarket.com/v2',
  timeout: 15000,
});

// Attach API key if provided
function attachApiKey(client) {
  client.interceptors.request.use((config) => {
    if (process.env.POLYMARKET_API_KEY) {
      config.headers['Authorization'] = `Bearer ${process.env.POLYMARKET_API_KEY}`;
    }
    return config;
  });
}
attachApiKey(gammaClient);
attachApiKey(clobClient);

// Response/error interceptor for logging
function attachErrorHandler(client, name) {
  client.interceptors.response.use(
    (res) => res,
    (err) => {
      const status = err.response?.status;
      const msg = err.response?.data?.message || err.message;
      console.error(`[${name}] ${status || 'Network'} Error: ${msg}`);
      return Promise.reject(err);
    }
  );
}
attachErrorHandler(gammaClient, 'GammaAPI');
attachErrorHandler(clobClient, 'CLOBAPI');

// ─── Gamma API helpers ───────────────────────────────────────────────────────

/**
 * Fetch a paginated list of markets from the Gamma API.
 * @param {object} params  Query params: limit, offset, active, closed, tag, etc.
 */
async function getMarkets(params = {}) {
  const defaults = { limit: 50, offset: 0, active: true };
  const merged = { ...defaults, ...params };
  const response = await gammaClient.get('/markets', { params: merged });
  return response.data;
}

/**
 * Fetch one page of markets via Gamma's keyset pagination, which (unlike
 * /markets) has no offset ceiling. Pass the previous page's next_cursor
 * as `afterCursor`. Returns { markets, next_cursor }.
 * @param {object} params
 * @param {string} [afterCursor]
 */
async function getMarketsKeyset(params = {}, afterCursor) {
  const query = { limit: 100, ...params };
  if (afterCursor) query.after_cursor = afterCursor;
  const response = await gammaClient.get('/markets/keyset', { params: query });
  return response.data;
}

/**
 * Gamma's full-text search over active events. Each event carries its markets in full.
 * @param {string} q
 * @param {number} [limitPerType]
 */
async function searchEvents(q, limitPerType = 20) {
  const response = await gammaClient.get('/public-search', {
    params: { q, limit_per_type: limitPerType, events_status: 'active' },
  });
  return response.data?.events || [];
}

/**
 * Fetch a single market by Gamma ID (numeric) or condition ID (0x…).
 * Gamma's /markets/{id} only accepts the numeric ID; condition IDs go through a filter.
 * Returns null when no market matches.
 * @param {string} id
 */
async function getMarketById(id) {
  if (/^0x[0-9a-f]+$/i.test(id)) {
    const response = await gammaClient.get('/markets', { params: { condition_ids: id } });
    const list = Array.isArray(response.data) ? response.data : [];
    return list[0] || null;
  }
  try {
    const response = await gammaClient.get(`/markets/${encodeURIComponent(id)}`);
    return response.data;
  } catch (err) {
    if (err.response?.status === 404 || err.response?.status === 422) return null;
    throw err;
  }
}

/**
 * Fetch a single event by slug or ID.
 * @param {string} eventId
 */
async function getEventById(eventId) {
  const response = await gammaClient.get(`/events/${eventId}`);
  return response.data;
}

// ─── CLOB API helpers ────────────────────────────────────────────────────────

/**
 * Fetch the order book for a given token (condition + outcome).
 * @param {string} tokenId  The CLOB token ID.
 */
async function getOrderBook(tokenId) {
  const response = await clobClient.get('/book', { params: { token_id: tokenId } });
  return response.data;
}

/**
 * Recent public trades for a market, newest first, from Polymarket's data API.
 * The API filters by condition ID only, so an outcome token filter is applied here.
 * Trader identity fields (wallet, name, profile) are dropped: the app doesn't need them.
 * @param {string} conditionId
 * @param {{ tokenId?: string, limit?: number }} [opts]
 */
async function getTrades(conditionId, { tokenId, limit = 50 } = {}) {
  const want = Math.min(Math.max(1, limit), 200);
  const response = await dataClient.get('/trades', {
    // Over-fetch when filtering to one outcome, since both outcomes come back mixed
    params: { condition: conditionId, limit: tokenId ? Math.min(want * 3, 500) : want },
  });
  const rows = Array.isArray(response.data?.data) ? response.data.data : [];
  return rows
    .filter((t) => !tokenId || t.token_id === tokenId)
    .slice(0, want)
    .map((t) => ({
      side: t.side,
      price: t.price,
      size: t.size,
      outcome: t.outcome,
      tokenId: t.token_id,
      timestamp: t.timestamp,
      transactionHash: t.transaction_hash,
    }));
}

/**
 * Fetch the last trade price for a given token.
 * @param {string} tokenId
 */
async function getMidPrice(tokenId) {
  const response = await clobClient.get('/last-trade-price', { params: { token_id: tokenId } });
  return response.data;
}

module.exports = {
  // Gamma
  getMarkets,
  getMarketsKeyset,
  searchEvents,
  getMarketById,
  getEventById,
  // CLOB
  getOrderBook,
  getTrades,
  getMidPrice,
};
