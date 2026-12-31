/**
 * Whether usage reports may go to a webhook set for one user. Its host has to
 * be in USAGE_WEBHOOK_HOSTS (comma-separated, e.g. "hooks.example.com"), or be
 * the host of USAGE_WEBHOOK_URL: otherwise anyone who can edit a user could
 * have this server send requests to machines on its own network.
 */
export function isAllowedWebhookUrl(value) {
    if (!value) return false;
    const url = parseHttpUrl(value);
    if (!url) return false;
    const hosts = (process.env.USAGE_WEBHOOK_HOSTS || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
    const own = parseHttpUrl(process.env.USAGE_WEBHOOK_URL);
    if (own) hosts.push(own.host);
    return hosts.includes(url.host) || hosts.includes(url.hostname);
}

function parseHttpUrl(value) {
    try {
        const url = new URL(String(value || ''));
        return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
    } catch {
        return null;
    }
}
