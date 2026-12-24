import { TLSConfig } from '../api/interfaces'
import { needsNodeFetch, nodeFetch } from './nodeFetch'
import { MAX_RESPONSE_BYTES } from './responseView'

export interface OutgoingRequest {
    url: string
    method: string
    headers: Record<string, string>
    body?: string | Uint8Array
    signal: AbortSignal
    tls?: TLSConfig
    proxy?: string
    /** Names of headers that hold a secret, next to Authorization and Cookie: another site never gets them. */
    secretHeaders?: string[]
}

export interface Answer {
    status: number
    statusText: string
    headers: Record<string, string>
    /** The Set-Cookie headers, one each. */
    setCookies: string[]
    body: Uint8Array
    /** The body was over MAX_RESPONSE_BYTES and wasn't kept. */
    tooLarge?: boolean
}

/** The cookie jar, for every address on the way. */
export interface Cookies {
    /** The Cookie header for an address, or null. */
    headerFor: (url: URL) => string | null
    received: (url: URL, setCookies: string[]) => void
}

const MAX_REDIRECTS = 20

function without (headers: Record<string, string>, names: string[]): Record<string, string> {
    const unwanted = names.map(name => name.toLowerCase())
    return Object.fromEntries(Object.entries(headers).filter(([name]) => !unwanted.includes(name.toLowerCase())))
}

function withCookies (headers: Record<string, string>, fromJar: string | null): Record<string, string> {
    const typed = Object.entries(headers).filter(([name]) => name.toLowerCase() === 'cookie').map(([, value]) => value)
    const all = [...typed, ...fromJar ? [fromJar] : []].filter(Boolean)
    return all.length ? { ...without(headers, ['cookie']), Cookie: all.join('; ') } : headers
}

/** Where the answer sends the request on to. Only web addresses: `app://callback?code=…` is for the user to see. */
function redirectTarget (answer: Answer, from: URL): URL | null {
    if (![301, 302, 303, 307, 308].includes(answer.status) || !answer.headers.location) {
        return null
    }
    try {
        const to = new URL(answer.headers.location, from)
        return /^https?:$/.test(to.protocol) ? to : null
    } catch {
        return null
    }
}

let lastId = 0

/** Through the app's main process (app/lib/apiRequests.ts), which can send and see cookies. */
async function sendFromMain (request: OutgoingRequest): Promise<Answer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { ipcRenderer } = require('electron')
    const id = String(++lastId)
    const cancel = () => ipcRenderer.send('api-client:cancel', id)
    request.signal.throwIfAborted()
    request.signal.addEventListener('abort', cancel, { once: true })
    try {
        const answer = await ipcRenderer.invoke('api-client:send', id, {
            url: request.url,
            method: request.method,
            headers: request.headers,
            body: request.body === undefined ? undefined : new Uint8Array(Buffer.from(request.body as any)),
            limit: MAX_RESPONSE_BYTES,
        })
        if (answer.error) {
            throw new Error(answer.error)
        }
        return answer
    } finally {
        request.signal.removeEventListener('abort', cancel)
    }
}

/**
 * Sends a request and follows its redirects the way a browser does. Every address gets the jar's cookies
 * for it, and the jar gets the cookies each one sets: a sign-in often sets them on a redirect.
 */
export async function sendRequest (first: OutgoingRequest, cookies: Cookies | null): Promise<Answer> {
    // The answer comes unpacked; with an Accept-Encoding of its own it wouldn't.
    let request = { ...first, headers: without(first.headers, ['accept-encoding']) }
    for (let redirects = 0; ; redirects++) {
        const url = new URL(request.url)
        const hop = { ...request, headers: withCookies(request.headers, cookies?.headerFor(url) ?? null) }
        const answer = await (needsNodeFetch(hop) ? nodeFetch(hop.url, hop) : sendFromMain(hop))
        cookies?.received(url, answer.setCookies)
        const next = redirectTarget(answer, url)
        if (!next) {
            return answer
        }
        if (redirects === MAX_REDIRECTS) {
            throw new Error(`Stopped after ${MAX_REDIRECTS} redirects`)
        }
        request = { ...request, url: next.href }
        const { method } = request
        if (answer.status === 303 && method !== 'GET' && method !== 'HEAD' || answer.status < 303 && method === 'POST') {
            request = { ...request, method: 'GET', body: undefined, headers: without(request.headers, ['content-type', 'content-length', 'content-encoding', 'content-language']) }
        }
        if (next.origin !== url.origin) {
            request.headers = without(request.headers, ['authorization', 'cookie', 'host', ...first.secretHeaders ?? []])
            request.tls = request.tls && { ...request.tls, clientCertPath: undefined, clientKeyPath: undefined }
        }
    }
}
