export const INSECURE_KEY_TRANSPORT_MESSAGE = 'Use https:// for this provider: the API key would be sent unencrypted.'

// Headers the providers put an API key in (OpenAI-style, Anthropic, Gemini, Azure).
const KEY_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key', 'api-key']

function parseUrl (url: string): URL | null {
    try {
        return new URL(url)
    } catch {
        return null
    }
}

/** Hosts a plain-http request reaches without leaving this machine. */
export function isLoopbackHost (hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
    return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host)
}

/**
 * True when `apiKey` would go over plain http to another machine, where
 * anyone on the path can read it. Keyless http (a LAN Ollama) is fine.
 */
export function sendsKeyInsecurely (url: string, apiKey: string): boolean {
    if (!apiKey.trim()) {
        return false
    }
    const parsed = parseUrl(url)
    return parsed?.protocol === 'http:' && !isLoopbackHost(parsed.hostname)
}

/** Throws before a request would send `apiKey` unencrypted. */
export function assertSecureKeyTransport (url: string, apiKey: string): void {
    if (sendsKeyInsecurely(url, apiKey)) {
        throw new Error(INSECURE_KEY_TRANSPORT_MESSAGE)
    }
}

/** The same check for a built request: its auth header, or Gemini's `?key=`. */
export function requestSendsKeyInsecurely (url: string, headers?: HeadersInit): boolean {
    const sent = new Headers(headers)
    const key = KEY_HEADERS.map(name => sent.get(name) ?? '').find(value => value.trim())
        ?? parseUrl(url)?.searchParams.get('key')
        ?? ''
    return sendsKeyInsecurely(url, key)
}
