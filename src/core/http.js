'use strict';
// JSON POST client for Google Maps Platform with timeouts and retries.

class ApiError extends Error {
  constructor(message, { status, retryable = false } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.retryable = retryable;
  }
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

function friendlyMessage(status, body) {
  const g = body && body.error;
  const detail = g && g.message ? g.message : `HTTP ${status}`;
  if (status === 400 && /API key/i.test(detail)) return 'Your Google API key was not accepted. Check it in Settings. (' + detail + ')';
  if (status === 403) return 'Google refused the request. Make sure the Places API (New) and Routes API are enabled for your key and billing is turned on. (' + detail + ')';
  if (status === 429) return 'Google says the request limit was reached. Wait a minute and try again. (' + detail + ')';
  return 'Google map service error: ' + detail;
}

function createClient({ apiKey, fetchImpl = globalThis.fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), timeoutMs = 20000, retries = 3, backoffMs = [800, 2000, 4000] } = {}) {
  if (!apiKey) throw new ApiError('No Google API key is set. Open Settings and paste your key.');

  async function post(url, body, fieldMask) {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': fieldMask },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        let data = null;
        try { data = await res.json(); } catch { data = null; }
        if (res.ok) return data || {};
        const err = new ApiError(friendlyMessage(res.status, data), { status: res.status, retryable: RETRYABLE.has(res.status) });
        if (!err.retryable) throw err;
        lastError = err;
      } catch (e) {
        if (e instanceof ApiError && !e.retryable) throw e;
        lastError = e instanceof ApiError ? e
          : new ApiError(e && e.name === 'AbortError' ? 'A Google map request timed out. Check your internet connection.' : 'Could not reach Google map services. Check your internet connection.', { retryable: true });
      } finally {
        clearTimeout(timer);
      }
      if (attempt < retries) await sleep(backoffMs[Math.min(attempt, backoffMs.length - 1)]);
    }
    throw lastError;
  }

  return { post };
}

module.exports = { ApiError, createClient };
