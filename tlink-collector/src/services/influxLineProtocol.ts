import { EventEmitter } from 'events'
import * as crypto from 'crypto'
import * as http from 'http'
import * as zlib from 'zlib'
import { Readable } from 'stream'
import { CollectorSample } from '../api/interfaces'
import { CollectorHandle } from './source'

/**
 * InfluxDB line protocol, received over the InfluxDB write API. Telegraf
 * (or anything that writes to InfluxDB) pushes metrics here instead of
 * being scraped. Plain Node, no Angular, so it can be tested directly.
 *
 *   cpu,cpu=cpu0,host=mac usage_idle=97.2,usage_user=1.3 1700000000000000000
 *   → /influx/cpu[cpu=cpu0][host=mac]/usage_idle = 97.2
 *     /influx/cpu[cpu=cpu0][host=mac]/usage_user = 1.3
 *
 * Tags become sorted `[key=value]` selectors and each field becomes a
 * leaf, the same path shape as gNMI and the Prometheus source, so the
 * Latest and Graphical views group it without changes.
 */

/** One parsed line: a measurement, its tags, its fields, maybe a time. */
export interface InfluxPoint {
    measurement: string
    tags: Record<string, string>
    fields: Record<string, number | string | boolean>
    /** Nanoseconds since epoch, when the line carried a timestamp. */
    timestampNs?: number
}

export interface ParsedLines {
    points: InfluxPoint[]
    /** Lines that weren't valid line protocol (skipped, like InfluxDB does). */
    badLines: number
    /** The first bad line's problem, for the error shown in the tab. */
    firstError?: string
}

/** Nanoseconds per unit of each write-API `precision` value (v1 and v2). */
const PRECISION_NS: Record<string, number> = {
    n: 1,
    ns: 1,
    u: 1e3,
    us: 1e3,
    µ: 1e3,
    ms: 1e6,
    s: 1e9,
    m: 60e9,
    h: 3600e9,
}

/** Nanoseconds per timestamp unit, or null for a precision InfluxDB wouldn't accept. */
export function precisionToNs (precision: string | null | undefined): number | null {
    if (!precision) { return 1 }
    return PRECISION_NS[precision] ?? null
}

/**
 * Split `text` at unescaped occurrences of `sep`, leaving escapes in
 * place. With `quotes`, separators inside "…" don't count (field sets
 * with string values).
 */
function splitUnescaped (text: string, sep: string, quotes = false): string[] {
    const parts: string[] = []
    let start = 0
    let inQuote = false
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (ch === '\\') {
            i++
            continue
        }
        if (quotes && ch === '"') {
            inQuote = !inQuote
        } else if (ch === sep && !inQuote) {
            parts.push(text.slice(start, i))
            start = i + 1
        }
    }
    parts.push(text.slice(start))
    return parts
}

/** Index of the first unescaped `ch` (outside "…" when `quotes`), or -1. */
function indexOfUnescaped (text: string, ch: string, quotes = false): number {
    let inQuote = false
    for (let i = 0; i < text.length; i++) {
        const c = text[i]
        if (c === '\\') {
            i++
            continue
        }
        if (quotes && c === '"') {
            inQuote = !inQuote
        } else if (c === ch && !inQuote) {
            return i
        }
    }
    return -1
}

/**
 * Undo line-protocol escapes: a backslash before one of `chars` (or
 * another backslash) is dropped; any other backslash is literal.
 */
function unescapeChars (text: string, chars: string): string {
    let out = ''
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        const next = i + 1 < text.length ? text[i + 1] : ''
        if (ch === '\\' && next && (chars.includes(next) || next === '\\')) {
            out += next
            i++
        } else {
            out += ch
        }
    }
    return out
}

const FLOAT_RE = /^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/
const TRUE_VALUES = new Set(['t', 'T', 'true', 'True', 'TRUE'])
const FALSE_VALUES = new Set(['f', 'F', 'false', 'False', 'FALSE'])

/** One field value: float, `12i`, `12u`, `"string"` or a boolean; null when invalid. */
export function parseFieldValue (raw: string): number | string | boolean | null {
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
        return unescapeChars(raw.slice(1, -1), '"')
    }
    if (/^-?\d+i$/.test(raw)) { return Number(raw.slice(0, -1)) }
    if (/^\d+u$/.test(raw)) { return Number(raw.slice(0, -1)) }
    if (TRUE_VALUES.has(raw)) { return true }
    if (FALSE_VALUES.has(raw)) { return false }
    if (FLOAT_RE.test(raw)) { return parseFloat(raw) }
    return null
}

/** One line of line protocol, or a reason it isn't valid. */
export function parseLine (line: string, precisionNs = 1): InfluxPoint | { error: string } {
    // Measurement and tags end at the first unescaped space.
    const keyEnd = indexOfUnescaped(line, ' ')
    if (keyEnd <= 0) { return { error: 'missing fields' } }
    const [rawMeasurement, ...rawTags] = splitUnescaped(line.slice(0, keyEnd), ',')
    const measurement = unescapeChars(rawMeasurement, ', ')
    if (!measurement) { return { error: 'missing measurement' } }
    const tags: Record<string, string> = {}
    for (const rawTag of rawTags) {
        const eq = indexOfUnescaped(rawTag, '=')
        if (eq <= 0 || eq === rawTag.length - 1) { return { error: `bad tag "${rawTag}"` } }
        tags[unescapeChars(rawTag.slice(0, eq), ',= ')] = unescapeChars(rawTag.slice(eq + 1), ',= ')
    }

    // Fields end at the first unescaped space outside a string value.
    const rest = line.slice(keyEnd + 1)
    const fieldsEnd = indexOfUnescaped(rest, ' ', true)
    const rawFields = fieldsEnd < 0 ? rest : rest.slice(0, fieldsEnd)
    const rawTime = fieldsEnd < 0 ? '' : rest.slice(fieldsEnd + 1).trim()
    if (!rawFields) { return { error: 'missing fields' } }
    const fields: Record<string, number | string | boolean> = {}
    for (const rawField of splitUnescaped(rawFields, ',', true)) {
        const eq = indexOfUnescaped(rawField, '=')
        if (eq <= 0) { return { error: `bad field "${rawField}"` } }
        const value = parseFieldValue(rawField.slice(eq + 1))
        if (value === null) { return { error: `bad field value "${rawField}"` } }
        fields[unescapeChars(rawField.slice(0, eq), ',= ')] = value
    }

    const point: InfluxPoint = { measurement, tags, fields }
    if (rawTime) {
        if (!/^-?\d+$/.test(rawTime)) { return { error: `bad timestamp "${rawTime}"` } }
        point.timestampNs = Number(rawTime) * precisionNs
    }
    return point
}

/** A write body: one point per valid line; comments and blank lines skipped. */
export function parseLineProtocol (body: string, precisionNs = 1): ParsedLines {
    const result: ParsedLines = { points: [], badLines: 0 }
    for (const raw of body.split('\n')) {
        const line = raw.replace(/\r$/, '').trimStart()
        if (!line || line.startsWith('#')) { continue }
        const parsed = parseLine(line, precisionNs)
        if ('error' in parsed) {
            result.badLines++
            result.firstError ??= `${parsed.error} in: ${line.slice(0, 120)}`
        } else {
            result.points.push(parsed)
        }
    }
    return result
}

/** The sample path of one field of a point. */
export function influxSamplePath (point: InfluxPoint, field: string): string {
    const keys = Object.keys(point.tags).sort()
    const selectors = keys.map(k => `[${k}=${point.tags[k]}]`).join('')
    return `/influx/${point.measurement}${selectors}/${field}`
}

/**
 * The samples of some points: one per field. Points without a timestamp
 * get `receivedNs`. `filter` keeps a field when it matches the
 * measurement or `measurement_field` (Telegraf's Prometheus-style name).
 */
export function pointsToSamples (
    points: InfluxPoint[],
    { receivedNs, target, filter }: { receivedNs: number, target: string, filter: RegExp | null },
): CollectorSample[] {
    const samples: CollectorSample[] = []
    for (const point of points) {
        for (const [field, value] of Object.entries(point.fields)) {
            if (filter && !filter.test(point.measurement) && !filter.test(`${point.measurement}_${field}`)) { continue }
            samples.push({
                timestampNs: point.timestampNs ?? receivedNs,
                path: influxSamplePath(point, field),
                value,
                kind: 'update',
                target,
            })
        }
    }
    return samples
}

function sameSecret (given: string, expected: string): boolean {
    const a = crypto.createHash('sha256').update(given).digest()
    const b = crypto.createHash('sha256').update(expected).digest()
    return crypto.timingSafeEqual(a, b)
}

/**
 * Whether a write may proceed. With no token set, anything is accepted.
 * With one, the writer must send it the way InfluxDB clients do:
 * `Authorization: Token …` (v2, Telegraf `outputs.influxdb_v2`),
 * `Bearer …`, basic auth with it as the password (v1, Telegraf
 * `outputs.influxdb` `password`), or `?p=…` (v1 query auth).
 */
export function writeAllowed (authorization: string | undefined, query: URLSearchParams, token: string | null | undefined): boolean {
    if (!token) { return true }
    const header = authorization ?? ''
    const scheme = /^(\w+)\s+(.+)$/.exec(header)
    if (scheme) {
        const kind = scheme[1].toLowerCase()
        const value = scheme[2].trim()
        if (kind === 'token' || kind === 'bearer') { return sameSecret(value, token) }
        if (kind === 'basic') {
            const decoded = Buffer.from(value, 'base64').toString('utf8')
            const colon = decoded.indexOf(':')
            return colon >= 0 && sameSecret(decoded.slice(colon + 1), token)
        }
        return false
    }
    const queryPassword = query.get('p')
    return queryPassword !== null && sameSecret(queryPassword, token)
}

/** Largest write body accepted, after decompression. */
export const MAX_WRITE_BYTES = 32 * 1024 * 1024

export interface InfluxListenerOptions {
    host: string
    port: number
    token?: string | null
    filter: RegExp | null
    /** Origin label on every sample (the profile name). */
    target: string
    /** Current time in ns, for points without a timestamp. Injectable for tests. */
    nowNs?: () => number
}

/** While another program has the port. */
const LISTEN_AGAIN_MS = 10_000

function reply (res: http.ServerResponse, status: number, body?: unknown): void {
    res.statusCode = status
    res.setHeader('X-Influxdb-Version', '1.8.10')
    if (body === undefined) {
        res.end()
        return
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(body))
}

/** Read a request body as text, gunzipping when asked, up to MAX_WRITE_BYTES. */
function readBody (req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const encoding = String(req.headers['content-encoding'] ?? '').toLowerCase()
        const source: Readable = encoding === 'gzip' ? req.pipe(zlib.createGunzip()) : req
        const chunks: Buffer[] = []
        let size = 0
        source.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > MAX_WRITE_BYTES) {
                reject(Object.assign(new Error(`Write body is over ${MAX_WRITE_BYTES / 1024 / 1024} MB`), { status: 413 }))
                req.destroy()
                return
            }
            chunks.push(chunk)
        })
        source.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        source.on('error', (err: Error) => reject(Object.assign(err, { status: 400 })))
    })
}

/**
 * Listen for InfluxDB writes on host:port. Accepts `POST /write` (v1)
 * and `POST /api/v2/write` (v2) with the `precision` query parameter;
 * answers `/ping`, `/health` and `/query` (so Telegraf's "create
 * database" call succeeds) without storing anything. A body with some
 * bad lines is accepted (204) and the problem is reported as an error;
 * one with only bad lines is refused (400).
 */
export function startInfluxListener (options: InfluxListenerOptions): CollectorHandle {
    const events = new EventEmitter() as CollectorHandle
    const nowNs = options.nowNs ?? (() => Date.now() * 1_000_000)

    const handleWrite = async (req: http.IncomingMessage, res: http.ServerResponse, query: URLSearchParams): Promise<void> => {
        const precisionNs = precisionToNs(query.get('precision'))
        if (precisionNs === null) {
            reply(res, 400, { error: `unknown precision "${query.get('precision')}"` })
            return
        }
        const body = await readBody(req)
        const parsed = parseLineProtocol(body, precisionNs)
        if (parsed.badLines) {
            const where = req.socket.remoteAddress ?? 'a writer'
            events.emit('error', new Error(`Skipped ${parsed.badLines} malformed line${parsed.badLines === 1 ? '' : 's'} from ${where}: ${parsed.firstError}`))
        }
        if (!parsed.points.length && parsed.badLines) {
            reply(res, 400, { error: `unable to parse: ${parsed.firstError}` })
            return
        }
        for (const sample of pointsToSamples(parsed.points, { receivedNs: nowNs(), target: options.target, filter: options.filter })) {
            events.emit('sample', sample)
        }
        if (!parsed.badLines) { events.emit('good') }
        reply(res, 204)
    }

    const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://listener')
        const route = url.pathname.replace(/\/+$/, '') || '/'
        if (route === '/ping') {
            reply(res, 204)
            return
        }
        if (route === '/health') {
            reply(res, 200, { name: 'NexTerm', status: 'pass' })
            return
        }
        const isWrite = route === '/write' || route === '/api/v2/write'
        if (!isWrite && route !== '/query') {
            reply(res, 404, { error: 'not found' })
            return
        }
        if (req.method !== 'POST') {
            reply(res, 405, { error: 'method not allowed' })
            return
        }
        if (!writeAllowed(req.headers.authorization, url.searchParams, options.token)) {
            events.emit('error', new Error(`Refused a write from ${req.socket.remoteAddress ?? 'a writer'}: it didn't send this profile's token`))
            req.resume()
            reply(res, 401, { error: 'authorization failed' })
            return
        }
        if (!isWrite) {
            req.resume()
            reply(res, 200, { results: [{ statement_id: 0 }] })
            return
        }
        handleWrite(req, res, url.searchParams).catch((err: Error & { status?: number }) => {
            if (!res.headersSent) { reply(res, err.status ?? 500, { error: err.message }) }
        })
    })

    let again: ReturnType<typeof setTimeout> | undefined = undefined
    const listen = (): void => {
        again = undefined
        server.listen(options.port, options.host)
    }
    server.on('error', (err: Error & { code?: string }) => {
        const reason = err.code === 'EADDRINUSE'
            ? `port ${options.port} is already in use`
            : err.code === 'EACCES' ? `not allowed to use port ${options.port}` : err.message
        events.emit('error', new Error(`Can't listen on ${options.host}:${options.port}: ${reason}`))
        if (err.code === 'EADDRINUSE' && !again) { again = setTimeout(listen, LISTEN_AGAIN_MS) }
    })
    server.on('listening', () => {
        const address = server.address()
        events.emit('good')
        events.emit('listening', typeof address === 'object' && address ? address.port : options.port)
    })
    listen()

    events.stop = () => {
        clearTimeout(again)
        server.close()
        server.closeAllConnections()
    }
    return events
}
