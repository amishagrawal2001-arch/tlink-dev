/**
 * Shared types for the provider-config sub-components. Mirrors the shapes
 * the monolithic ProviderConfigComponent used to hold inline, so each child
 * can continue to talk to `ConfigProviderService` without knowing about its
 * siblings.
 */

export type ProviderFieldType = 'text' | 'password' | 'number' | 'checkbox';

export interface ProviderField {
    key: string;
    label: string;
    type: ProviderFieldType;
    required?: boolean;
    default?: any;
    placeholder?: string;
}

export interface ProviderTemplate {
    name: string;
    description: string;
    icon: string;
    defaultURL?: string;
    fields: ProviderField[];
}

export interface ModelOption {
    id: string;
    ownedBy?: string;
    provider?: string;
}

export interface TestResult {
    ok: boolean;
    message: string;
}

/**
 * API-key format rules per provider — kept identical to the previous
 * inline `apiKeyPatterns` map so validation behavior doesn't drift.
 */
export const API_KEY_PATTERNS: { [key: string]: RegExp } = {
    openai: /^sk-[a-zA-Z0-9-]{20,}$/,
    anthropic: /^sk-ant-[a-zA-Z0-9-]+$/,
    minimax: /^[a-zA-Z0-9]{32,}$/,
    glm: /^[a-zA-Z0-9._-]+$/,
};

export const API_KEY_HINTS: { [key: string]: string } = {
    openai: 'OpenAI API Key should start with sk-',
    anthropic: 'Anthropic API Key should start with sk-ant-',
    minimax: 'Deepseek API Key should be 32+ alphanumeric characters',
    glm: 'GLM API Key format is incorrect',
};

export function validateApiKeyFormat(
    providerName: string,
    apiKey: string,
    t?: any,
): TestResult {
    if (!apiKey || apiKey.trim().length === 0) {
        return { ok: false, message: t?.providers?.apiKeyRequired || 'API Key cannot be empty' };
    }
    const pattern = API_KEY_PATTERNS[providerName];
    if (pattern && !pattern.test(apiKey)) {
        return { ok: false, message: API_KEY_HINTS[providerName] || 'API Key format may be incorrect' };
    }
    return { ok: true, message: '' };
}

/**
 * Translate a non-2xx upstream response into a human-readable message.
 * Corporate proxies (Zscaler, Squid) commonly reply with HTML; dump a
 * short hint instead of a wall of `<!doctype html...>` text.
 */
export function describeUpstreamError(status: number, body: string): string {
    const trimmed = (body ?? '').trim();
    const looksHtml = trimmed.startsWith('<') || trimmed.toLowerCase().includes('<!doctype');
    const zscaler = /zscaler/i.test(trimmed);
    if (looksHtml) {
        if (zscaler) {
            return `Status ${status}: blocked by Zscaler proxy. Ask IT to allow the provider's domain, or use a different network.`;
        }
        if (status === 407) return `Status ${status}: proxy authentication required.`;
        if (status === 504 || status === 502 || status === 503) {
            return `Status ${status}: gateway / proxy timeout. The request didn't reach the provider — likely a corporate firewall.`;
        }
        return `Status ${status}: upstream returned an HTML error page (likely a proxy / firewall block).`;
    }
    return `Status ${status}: ${trimmed.substring(0, 200)}`;
}
