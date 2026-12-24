import { APIClientOptions, BodyType, GraphQLPayload, HttpMethod } from '../api/interfaces'

/**
 * The text a request puts on the wire, shared by sending it and by the
 * "Copy as …" exports, so an exported command sends what the app sends.
 */

/** GET and HEAD requests are sent without their body. */
export function sendsBody (method: HttpMethod): boolean {
    return method !== 'GET' && method !== 'HEAD'
}

/** The urlencoded editor's text (`key=value` pairs, one per line or `&`-joined) as sent. */
export function encodeFormBody (text: string): string {
    const params = new URLSearchParams()
    for (const pair of text.split(/\r?\n|&/).map(s => s.trim()).filter(Boolean)) {
        const idx = pair.indexOf('=')
        if (idx > 0) {
            params.append(pair.slice(0, idx), pair.slice(idx + 1))
        } else {
            params.append(pair, '')
        }
    }
    return params.toString()
}

/**
 * The reverse: an encoded form body as lines for the urlencoded editor, or
 * null when the editor would send something else (a value with an `&` or a
 * line break in it, or text that isn't a form at all, such as JSON).
 */
export function decodeFormBody (body: string): string | null {
    if (!/^[^\s{}[\]"<>\\^`|]+$/.test(body)) {
        return null
    }
    const params = new URLSearchParams(body)
    const lines = [...params].map(([key, value]) => `${key}=${value}`).join('\n')
    return encodeFormBody(lines) === params.toString() ? lines : null
}

function graphqlBody (payload: GraphQLPayload | undefined): string {
    let variables: unknown = {}
    if (payload?.variables.trim()) {
        try { variables = JSON.parse(payload.variables) } catch { /* leave as {} */ }
    }
    return JSON.stringify({
        query: payload?.query ?? '',
        variables,
        // Servers look an empty name up and refuse it; null means "the only one".
        operationName: payload?.operationName?.trim() ? payload.operationName : null,
    })
}

/** The body as sent, or null for none and for the types that aren't text (form data, a file). */
export function textBody (options: APIClientOptions): string | null {
    switch (options.bodyType) {
        case 'json':
        case 'text':
            return options.body
        case 'urlencoded':
            return encodeFormBody(options.body)
        case 'graphql':
            return graphqlBody(options.graphql)
        default:
            return null
    }
}

/** The Content-Type added when the request has none of its own. */
export function defaultContentType (type: BodyType): string | null {
    switch (type) {
        case 'json':
        case 'graphql':
            return 'application/json'
        case 'urlencoded':
            return 'application/x-www-form-urlencoded'
        default:
            return null
    }
}

/** `url` with a query parameter added; also works on one that still has a {{variable}} in it. */
export function withQueryParam (url: string, name: string, value: string): string {
    try {
        const u = new URL(url)
        u.searchParams.set(name, value)
        return u.toString()
    } catch {
        return `${url}${url.includes('?') ? '&' : '?'}${encodeURIComponent(name)}=${encodeURIComponent(value)}`
    }
}
