import type { ClientRequest, Net, Session } from 'electron'

export interface ApiRequest {
    url: string
    method: string
    headers: Record<string, string>
    body?: Uint8Array
    /** A longer response body isn't kept. */
    limit: number
}

export interface ApiAnswer {
    status: number
    statusText: string
    headers: Record<string, string>
    /** The Set-Cookie headers, one each. */
    setCookies: string[]
    body: Uint8Array
    tooLarge: boolean
    /** Why there is no answer. */
    error?: string
}

/** Tells the session's hooks which of our requests they are looking at. Never sent. */
const MARK = 'x-nexterm-request'

/** About the connection, which is Chromium's: a wrong Content-Length or Transfer-Encoding leaves the server waiting. */
const NOT_SENT = new Set(['connection', 'content-length', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'])

interface AnswerHead {
    statusCode: number
    statusMessage: string
    headers: Record<string, string | string[]>
}

function takeHeader (headers: AnswerHead['headers'], name: string): string[] {
    const key = Object.keys(headers).find(k => k.toLowerCase() === name)
    return key ? [headers[key]].flat() : []
}

/**
 * Sends the API client's requests from the main process. A page's fetch can neither send a Cookie header
 * nor see a Set-Cookie one. Redirects are answers here: the API client follows them, with its own cookies.
 *
 * The session is separate from the app's, which adds a Content-Security-Policy to every response.
 */
export class ApiRequests {
    private running = new Map<string, { request: ClientRequest, headers: Record<string, string>, setCookies: string[] }>()
    private network: Pick<Net, 'request'>
    private newSession: () => Session
    private session?: Session

    // Not parameter properties: the tests run this file with its types stripped.
    constructor (net: Pick<Net, 'request'>, openSession: () => Session) {
        this.network = net
        this.newSession = openSession
    }

    async send (id: string, init: ApiRequest): Promise<ApiAnswer> {
        const answer: ApiAnswer = { status: 0, statusText: '', headers: {}, setCookies: [], body: new Uint8Array(0), tooLarge: false }
        try {
            await this.run(id, init, answer)
        } catch (error) {
            // Returned: an error thrown to the window gets "Error invoking remote method…" in front.
            answer.error = String(error?.message ?? error)
        } finally {
            this.running.delete(id)
        }
        return answer
    }

    cancel (id: string): void {
        this.running.get(id)?.request.abort()
    }

    private run (id: string, init: ApiRequest, answer: ApiAnswer): Promise<void> {
        this.session ??= this.watched(this.newSession())
        const request = this.network.request({ url: init.url, method: init.method, session: this.session, redirect: 'manual', credentials: 'omit' })
        const headers = Object.fromEntries(Object.entries(init.headers).filter(([name]) => !NOT_SENT.has(name.toLowerCase())))
        this.running.set(id, { request, headers, setCookies: answer.setCookies })
        return new Promise<void>((resolve, reject) => {
            request.on('error', reject)
            request.on('abort', () => reject(new Error('Request cancelled')))
            // Not followed, so Electron ends the request here, and its body is never read.
            request.on('redirect', (...event) => {
                this.describe(answer, { statusCode: event[0], statusMessage: '', headers: event[3] })
                resolve()
            })
            request.on('response', response => {
                this.describe(answer, response)
                const chunks: Buffer[] = []
                let size = 0
                response.on('data', chunk => {
                    size += chunk.length
                    if (size > init.limit) {
                        answer.tooLarge = true
                        resolve()
                        request.abort()
                    } else {
                        chunks.push(chunk)
                    }
                })
                response.on('end', () => {
                    answer.body = Buffer.concat(chunks)
                    resolve()
                })
                response.on('aborted', () => reject(new Error('The connection closed before the whole answer arrived')))
                response.on('error', reject)
            })
            request.setHeader(MARK, id)
            request.end(init.body?.length ? Buffer.from(init.body) : undefined)
        })
    }

    private describe (answer: ApiAnswer, head: AnswerHead): void {
        answer.status = head.statusCode
        answer.statusText = head.statusMessage
        for (const [name, value] of Object.entries(head.headers)) {
            answer.headers[name.toLowerCase()] = [value].flat().join(', ')
        }
        if (answer.setCookies.length) {
            answer.headers['set-cookie'] = answer.setCookies.join(', ')
        }
    }

    /**
     * Electron refuses a request that is given a Referer or Host, and leaves Set-Cookie out of a redirect's
     * headers. The session's hooks can set the first two and see the other.
     */
    private watched (session: Session): Session {
        const ids = new Map<number, string>()
        session.webRequest.onBeforeSendHeaders((details, callback) => {
            const [id] = takeHeader(details.requestHeaders, MARK)
            if (id) {
                ids.set(details.id, id)
            }
            const typed = this.running.get(id)?.headers ?? {}
            const replaced = new Set([MARK, ...Object.keys(typed).map(name => name.toLowerCase())])
            const others = Object.entries(details.requestHeaders).filter(([name]) => !replaced.has(name.toLowerCase()))
            callback({ requestHeaders: { ...Object.fromEntries(others), ...typed } })
        })
        session.webRequest.onHeadersReceived((details, callback) => {
            this.running.get(ids.get(details.id) ?? '')?.setCookies.push(...takeHeader(details.responseHeaders ?? {}, 'set-cookie'))
            ids.delete(details.id)
            callback({})
        })
        session.webRequest.onErrorOccurred(details => ids.delete(details.id))
        return session
    }
}
