// Reads configuration from the environment. Nothing here is required: with no .env
// at all the app runs in DEMO mode with simulated dealers.

/**
 * Decide the effective mode. "live" is only honoured when every key the live
 * path needs is present; otherwise we fall back to "demo" and say why.
 */
export function resolveMode(env = process.env) {
  const requested = (env.MODE || 'demo').trim().toLowerCase();
  if (requested !== 'live') return { mode: 'demo', requested, missing: [] };

  const needed = ['BOLNA_API_KEY', 'BOLNA_AGENT_ID', 'PUBLIC_BASE_URL', 'LLM_API_KEY'];
  const missing = needed.filter((k) => !env[k] || !env[k].trim());
  return missing.length
    ? { mode: 'demo', requested, missing }
    : { mode: 'live', requested, missing: [] };
}

/** Positive number of seconds from env, as milliseconds; `fallback` (ms or null) otherwise. */
function secondsMs(value, fallback) {
  const n = Number(value);
  return value != null && value !== '' && Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : fallback;
}

export function loadConfig(env = process.env) {
  const port = Number.parseInt(env.PORT ?? '3000', 10);
  return {
    port: Number.isFinite(port) ? port : 3000,
    ...resolveMode(env),
    bolnaWebhookToken: env.BOLNA_WEBHOOK_TOKEN?.trim() || null,
    buyerArea: env.BUYER_AREA?.trim() || 'Peenya, Bengaluru',
    callTimeoutMs: secondsMs(env.CALL_TIMEOUT_SECONDS, 90000),
    retryDelayMs: secondsMs(env.RETRY_DELAY_SECONDS, null), // null: 4 s in demo, 20 s live
  };
}
