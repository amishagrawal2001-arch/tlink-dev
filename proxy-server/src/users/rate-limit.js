const globalWindowMs = parseInt(process.env.USER_RATE_LIMIT_WINDOW_MS || '60000', 10);
const globalMax = parseInt(process.env.USER_RATE_LIMIT_MAX || '0', 10); // 0 = disabled

// in-memory buckets: user id -> provider -> { windowStart:number, count:number }.
// Maps: a user may have any name, "__proto__" included.
const buckets = new Map();

export function checkRateLimit({ userId, provider, userConfig }) {
    if (!userId || !provider) return { ok: true };

    const perProvider = userConfig?.rateLimitByProvider?.[provider];
    const cfg = perProvider || userConfig?.rateLimit || {};
    const max = Number.isFinite(cfg.max) ? cfg.max : globalMax;
    const windowMs = Number.isFinite(cfg.windowMs) ? cfg.windowMs : globalWindowMs;
    if (!max || max <= 0) return { ok: true }; // disabled

    const own = buckets.get(userId) || new Map();
    buckets.set(userId, own);
    const bucket = own.get(provider) || { windowStart: Date.now(), count: 0 };
    own.set(provider, bucket);

    const now = Date.now();
    if (now - bucket.windowStart >= windowMs) {
        bucket.windowStart = now;
        bucket.count = 0;
    }

    if (bucket.count >= max) {
        const retryAfterMs = windowMs - (now - bucket.windowStart);
        return { ok: false, retryAfterMs, reason: 'rate_limit', max, windowMs };
    }

    bucket.count += 1;
    return { ok: true };
}
