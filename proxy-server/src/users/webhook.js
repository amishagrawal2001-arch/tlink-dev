/**
 * The address usage reports for one user may go to, or null. Its host has to
 * be in USAGE_WEBHOOK_HOSTS (comma-separated, e.g. "hooks.example.com"), or be
 * the host of USAGE_WEBHOOK_URL: otherwise anyone who can edit a user could
 * have this server send requests to machines on its own network. The address
 * is built from the host in that list, not from the one that was typed.
 */
export function allowedWebhookUrl(value) {
    const url = parseHttpUrl(value);
    if (!url) return null;
    const hosts = (process.env.USAGE_WEBHOOK_HOSTS || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
    const own = parseHttpUrl(process.env.USAGE_WEBHOOK_URL);
    if (own) hosts.push(own.host);
    const host = hosts.find(h => h === url.host || h === url.hostname);
    const target = host ? parseHttpUrl(`${url.protocol === 'http:' ? 'http' : 'https'}://${host}`) : null;
    if (!target) return null;
    target.port = url.port;
    target.username = url.username;
    target.password = url.password;
    target.pathname = url.pathname;
    target.search = url.search;
    return target.href;
}

export function isAllowedWebhookUrl(value) {
    return allowedWebhookUrl(value) !== null;
}

function parseHttpUrl(value) {
    try {
        const url = new URL(String(value || ''));
        return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
    } catch {
        return null;
    }
}
