import { TLSConfig } from '../api/interfaces'
import { bareHost, proxyAddress } from './proxy'
import { MAX_RESPONSE_BYTES } from './responseView'

/**
 * Node-side fetch shim — same call signature shape as the browser's
 * fetch, but reaches all the way down to Node's http/https stack so we
 * can plumb mTLS, custom CAs, "ignore TLS errors", and HTTP proxies.
 *
 * We only route through here when the request needs Node-level
 * features. Plain HTTP / HTTPS without TLS overrides + no proxy keeps
 * the renderer's fetch path (lighter, supports streaming + AbortSignal
 * out of the box).
 *
 * Limitations:
 *   - No streaming response — we collect the full body into memory, up
 *     to MAX_RESPONSE_BYTES.
 *   - HTTP proxy: CONNECT for HTTPS, plain forward for HTTP. Supports
 *     basic auth in the proxy URL (http://user:pass@host:port).
 *   - Cancellation: honored via the supplied AbortSignal.
 */

export interface NodeFetchInit {
    method: string
    headers: Record<string, string>
    body?: string | Uint8Array | undefined
    signal?: AbortSignal
    tls?: TLSConfig
    proxy?: string
}

export interface NodeFetchResponse {
    status: number
    statusText: string
    headers: Record<string, string>
    /** Raw response bytes — caller decodes as needed. */
    body: Uint8Array
    /** The body was over MAX_RESPONSE_BYTES and wasn't kept. */
    tooLarge?: boolean
}

/**
 * Returns true if `init` requires the Node-side path. The renderer's
 * fetch is plenty for the common case; we only switch when one of
 * the Node-only knobs is in play.
 */
export function needsNodeFetch (init: NodeFetchInit): boolean {
    if (init.proxy?.trim()) {return true}
    const { tls } = init
    if (!tls) {return false}
    if (tls.clientCertPath?.length) {return true}
    if (tls.clientKeyPath?.length) {return true}
    if (tls.caPath?.length) {return true}
    if (tls.rejectUnauthorized === false) {return true}
    return false
}

/** Calls `cancel` when the request is cancelled or times out, or right away if it already was. */
function whenAborted (signal: AbortSignal | undefined, cancel: () => void): void {
    if (signal?.aborted) {
        cancel()
    } else {
        signal?.addEventListener('abort', cancel, { once: true })
    }
}

/**
 * Asks an HTTP proxy for a tunnel (CONNECT) to `target` ("host:port") and
 * returns the socket; TLS with the server itself runs inside it.
 */
async function openTunnel (proxyUrl: string, target: string, signal?: AbortSignal): Promise<any> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http')
    const proxy = proxyAddress(proxyUrl)

    return new Promise<any>((resolve, reject) => {
        const req = http.request({
            method: 'CONNECT',
            host: proxy.host,
            port: proxy.port,
            path: target,
            headers: { Host: target, ...proxy.headers },
            agent: false,
        })
        req.on('connect', (res: any, socket: any, head: Buffer) => {
            if (res.statusCode < 200 || res.statusCode > 299) {
                socket.destroy()
                reject(new Error(`Proxy CONNECT failed: ${res.statusCode} ${res.statusMessage}`))
                return
            }
            if (head.length) {
                socket.unshift(head)
            }
            resolve(socket)
        })
        req.on('error', (err: Error) => {
            reject(signal?.aborted ? err : new Error(`Proxy ${proxy.host}:${proxy.port}: ${err.message}`))
        })
        whenAborted(signal, () => req.destroy(new Error('Request cancelled')))
        req.end()
    })
}

export async function nodeFetch (urlString: string, init: NodeFetchInit): Promise<NodeFetchResponse> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const https = require('https')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const net = require('net')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const tls = require('tls')

    const target = new URL(urlString)
    const targetHost = bareHost(target)
    const isHttps = target.protocol === 'https:'

    // Resolve TLS config — read cert/key/ca from disk if paths are set.
    const tlsOpts: any = {}
    if (init.tls) {
        if (init.tls.rejectUnauthorized === false) {
            tlsOpts.rejectUnauthorized = false
        }
        if (init.tls.clientCertPath) {
            tlsOpts.cert = await fs.promises.readFile(init.tls.clientCertPath)
        }
        if (init.tls.clientKeyPath) {
            tlsOpts.key = await fs.promises.readFile(init.tls.clientKeyPath)
        }
        if (init.tls.caPath) {
            tlsOpts.ca = await fs.promises.readFile(init.tls.caPath)
        }
    }

    // Build request options for the destination — possibly via proxy.
    const reqOpts: any = {
        method: init.method,
        headers: { ...init.headers },
        ...tlsOpts,
    }

    if (init.proxy?.trim() && isHttps) {
        // HTTPS via CONNECT tunnel (most corp proxies)
        const port = target.port || '443'
        const socket = await openTunnel(init.proxy, `${target.hostname}:${port}`, init.signal)
        reqOpts.host = targetHost
        reqOpts.port = port
        reqOpts.path = target.pathname + target.search
        // A request option: https.Agent ignores a createConnection given to
        // its constructor and connects directly, past the proxy.
        reqOpts.createConnection = () => tls.connect({
            ...tlsOpts,
            socket,
            host: targetHost,
            // Server names in TLS can't be IP addresses.
            servername: net.isIP(targetHost) ? '' : targetHost,
            ALPNProtocols: ['http/1.1'],
        })
    } else if (init.proxy?.trim()) {
        // Plain HTTP through proxy: use the proxy as the destination
        // and emit the full URL in the request line. Node's http
        // does this when path is the absolute URL.
        const proxy = proxyAddress(init.proxy)
        reqOpts.host = proxy.host
        reqOpts.port = proxy.port
        reqOpts.path = urlString
        Object.assign(reqOpts.headers, proxy.headers)
    } else {
        reqOpts.host = targetHost
        reqOpts.port = target.port || (isHttps ? '443' : '80')
        reqOpts.path = target.pathname + target.search
    }

    // Ensure Host is set for the *destination*, not the proxy.
    if (!Object.keys(reqOpts.headers).some(k => k.toLowerCase() === 'host')) {
        reqOpts.headers['Host'] = target.host
    }

    return new Promise<NodeFetchResponse>((resolve, reject) => {
        const lib = isHttps ? https : http
        const req = lib.request(reqOpts, (res: any) => {
            const chunks: Buffer[] = []
            let size = 0
            const finish = (body: Uint8Array, tooLarge: boolean) => {
                const headers: Record<string, string> = {}
                for (const [k, v] of Object.entries<any>(res.headers)) {
                    headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v)
                }
                resolve({
                    status: res.statusCode ?? 0,
                    statusText: res.statusMessage ?? '',
                    headers,
                    body,
                    tooLarge,
                })
            }
            res.on('data', (c: Buffer) => {
                size += c.length
                if (size > MAX_RESPONSE_BYTES) {
                    finish(new Uint8Array(0), true)
                    req.destroy()
                    return
                }
                chunks.push(c)
            })
            res.on('end', () => finish(new Uint8Array(Buffer.concat(chunks)), false))
            res.on('error', (err: Error) => reject(err))
        })
        req.on('error', (err: Error) => reject(err))

        // Bridge AbortSignal into the Node request.
        whenAborted(init.signal, () => req.destroy(new Error('Request cancelled')))

        // In one go, so that Node sends a Content-Length.
        req.end(init.body === undefined ? undefined : Buffer.from(init.body as any))
    })
}
