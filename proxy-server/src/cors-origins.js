/**
 * Whether a page of `origin` may call this server. `allowed` holds origins;
 * a "*" in one stands for any part of the name or port, as in
 * "http://localhost:*" or "https://*.example.com".
 */
export function isAllowedOrigin(origin, allowed) {
    if (allowed.includes('*') || !origin) return true;
    return allowed.some(entry => {
        const pattern = entry.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '[^/]*');
        return new RegExp(`^${pattern}$`, 'i').test(origin);
    });
}
