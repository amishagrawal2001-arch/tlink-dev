/* eslint-disable @typescript-eslint/no-use-before-define, @typescript-eslint/max-params */
import { Injectable } from '@angular/core'
import { isEncryptedSecret, withoutCredentials } from 'tlink-core'
import { EventEmitter } from 'events'
import * as http from 'http'
import * as https from 'https'
import * as url from 'url'
import { CollectorProfile, CollectorSample } from '../api'
import { CollectorHandle, asError } from './source'
import { compileFilter } from './metricFilter'

/**
 * One sample parsed from the Prometheus text-exposition format. Labels
 * are the (optional) label map inside `{…}`; value and optional
 * timestampMs are the trailing numeric fields.
 */
export interface PrometheusSample {
    name: string
    labels: Record<string, string>
    value: number
    timestampMs?: number
    /** Whether it only grows, when the endpoint says so (`# TYPE`). */
    counter?: boolean
}

/** One read may take this long, or a whole interval when that is longer. */
const SCRAPE_TIMEOUT_MS = 15_000
/** Something that sends more than this isn't a metrics page. */
const MAX_BODY_BYTES = 128 * 1024 * 1024

/**
 * HTTP scrape adapter for Prometheus / Telegraf endpoints.
 *
 * Hits `profile.options.url` every `scrapeIntervalSec` seconds, parses
 * the text-exposition response, and emits one `CollectorSample` per
 * metric time-series. Path convention mirrors gNMI so the Latest /
 * Graphical views already group correctly:
 *
 *   up{instance="localhost:9090",job="prometheus"} 1
 *   → /prometheus/up[instance=localhost:9090][job=prometheus]
 *
 *   go_goroutines 42
 *   → /prometheus/go_goroutines
 *
 * A failed read (HTTP 500, a dropped connection) is reported and the next
 * one goes on as planned. A read that is still running when the next is due
 * isn't doubled up. A URL that can't work throws from start().
 *
 * Also covers Telegraf — its `prometheus_client` output serves the
 * same format at port 9273 by default, so no separate code path.
 */
@Injectable({ providedIn: 'root' })
export class PrometheusCollectorService {
    start (profile: CollectorProfile): CollectorHandle {
        const parsed = metricsUrl(profile.options.url)
        const intervalMs = Math.max(1, profile.options.scrapeIntervalSec ?? 10) * 1000
        const filterRe = compileFilter(profile.options.metricFilter)
        const request: ScrapeRequest = {
            url: parsed,
            auth: buildAuthHeader(profile, parsed),
            insecureTls: Boolean(profile.options.insecureTls),
            timeoutMs: Math.max(SCRAPE_TIMEOUT_MS, intervalMs),
        }
        const handle = new EventEmitter() as unknown as CollectorHandle

        let running: Scrape | null = null
        let stopped = false

        const doScrape = async (): Promise<void> => {
            if (running) { return }
            running = scrapeOnce(request)
            try {
                const scraped = await running.samples
                // stop() may have run meanwhile.
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                if (stopped) { return }
                if (!scraped.length) { throw new Error('The answer has no metrics. Is this the address of a metrics page (often …/metrics)?') }
                const nowMs = Date.now()
                const filtered = filterRe
                    ? scraped.filter(s => filterRe.test(s.name))
                    : scraped
                if (!filtered.length) { throw new Error(`The metric filter leaves out all ${scraped.length} metrics`) }
                for (const s of filtered) {
                    const sample: CollectorSample = {
                        timestampNs: (s.timestampMs ?? nowMs) * 1_000_000,
                        path: pathForSample(s),
                        value: s.value,
                        kind: 'update',
                        target: profile.name,
                        counter: s.counter,
                    }
                    handle.emit('sample', sample)
                }
                handle.emit('good')
            } catch (err) {
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                if (!stopped) { handle.emit('error', asError(err)) }
            } finally {
                running = null
            }
        }

        // Fire the first scrape immediately so the UI has data on
        // first render instead of waiting a full interval.
        const kickoff = setTimeout(() => void doScrape(), 50)
        const timer = setInterval(() => void doScrape(), intervalMs)
        handle.stop = () => {
            clearTimeout(kickoff)
            clearInterval(timer)
            stopped = true
            running?.cancel()
        }
        return handle
    }
}

/** The address of a metrics page; `10.0.0.1:9100/metrics` is meant as http. Throws when it can't be one. */
export function metricsUrl (text: string | null | undefined): url.URL {
    const given = (text ?? '').trim()
    if (!given) {
        throw new Error('Enter the URL of the metrics page in the profile (e.g. http://localhost:9090/metrics)')
    }
    let parsed: url.URL | null = null
    try {
        parsed = new url.URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `http://${given}`)
    } catch { /* said below */ }
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
        throw new Error(`"${withoutCredentials(given)}" isn't the URL of a metrics page (http://… or https://…)`)
    }
    return parsed
}

// ─── HTTP transport ───────────────────────────────────────────────

/**
 * Fetch a Prometheus-format /metrics endpoint and return parsed samples.
 * Uses node:http / node:https directly rather than global fetch — need
 * granular TLS control (rejectUnauthorized) for self-signed test certs
 * and the native API gives it to us without an undici workaround.
 */
interface ScrapeRequest {
    url: url.URL
    auth: string | null
    insecureTls: boolean
    timeoutMs: number
}

interface Scrape {
    samples: Promise<PrometheusSample[]>
    /** Ends the request. (An AbortSignal of the window isn't one that Node's http takes.) */
    cancel: () => void
}

function scrapeOnce ({ url: parsed, auth, insecureTls, timeoutMs }: ScrapeRequest): Scrape {
    const isHttps = parsed.protocol === 'https:'
    const lib = isHttps ? https : http

    const headers: Record<string, string> = {
        accept: 'text/plain; version=0.0.4, */*',
        'user-agent': 'NexTerm',
    }
    if (auth) { headers.authorization = auth }

    const requestOptions: https.RequestOptions = {
        protocol: parsed.protocol,
        // http.request wants an IPv6 address without its brackets.
        hostname: parsed.hostname.replace(/^\[(.*)\]$/, '$1'),
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers,
    }
    if (isHttps && insecureTls) {
        // rejectUnauthorized=false is only honored on the HTTPS request —
        // the http module ignores it. Guard the cast so TS stays happy.
        (requestOptions).rejectUnauthorized = false
    }

    let cancel = (): void => undefined
    const samples = new Promise<PrometheusSample[]>((resolve, reject) => {
        // The first reason counts, not what follows from ending the request.
        const giveUp = (reason: string): void => {
            reject(new Error(reason))
            req.destroy()
        }
        const req = lib.request(requestOptions, res => {
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume()
                reject(new Error(`The page has moved (${res.statusCode}) to ${withoutCredentials(res.headers.location)}. Enter that URL in the profile.`))
                return
            }
            if (res.statusCode !== 200) {
                res.resume()
                reject(new Error(`HTTP ${res.statusCode ?? '?'} ${res.statusMessage ?? ''}`.trim() + (res.statusCode === 401 || res.statusCode === 403 ? ': check the login in the profile' : '')))
                return
            }
            const chunks: Buffer[] = []
            let size = 0
            res.on('data', (chunk: Buffer) => {
                size += chunk.length
                chunks.push(chunk)
                if (size > MAX_BODY_BYTES) { giveUp(`The answer is over ${MAX_BODY_BYTES / 1024 / 1024} MB`) }
            })
            res.on('end', () => resolve(parsePromText(Buffer.concat(chunks).toString('utf8'))))
            res.on('error', () => giveUp('The connection was closed in the middle of the answer'))
        })
        const deadline = setTimeout(() => giveUp(`No complete answer within ${timeoutMs / 1000} s`), timeoutMs)
        req.on('close', () => clearTimeout(deadline))
        req.on('error', reject)
        req.end()
        cancel = () => giveUp('Stopped')
    })
    return { samples, cancel }
}

function buildAuthHeader (profile: CollectorProfile, address: url.URL): string | null {
    const { bearerToken } = profile.options
    // The form's login comes before one in the URL (user:password@host).
    const inForm = Boolean(profile.options.username ?? '') || Boolean(profile.options.password ?? '')
    const username = inForm ? profile.options.username : decodeURIComponent(address.username)
    const password = inForm ? profile.options.password : decodeURIComponent(address.password)
    if (isEncryptedSecret(password) || isEncryptedSecret(bearerToken)) {
        throw new Error('The saved credentials can\'t be read on this computer (they were saved on another one, or the keychain refused access). Enter them again in the profile.')
    }
    // Bearer wins when both are set — matches how most exporters
    // document their auth options.
    if (bearerToken) { return `Bearer ${bearerToken}` }
    if ((username ?? '') || (password ?? '')) {
        const token = Buffer.from(`${username ?? ''}:${password ?? ''}`).toString('base64')
        return `Basic ${token}`
    }
    return null
}

// ─── Path formatting ──────────────────────────────────────────────

/**
 * Build the CollectorSample path for a Prometheus series. Sorted-key
 * label encoding keeps paths stable across scrapes — Prometheus doesn't
 * guarantee label ordering in /metrics output, and the Latest view
 * groups by path identity.
 */
function pathForSample (s: PrometheusSample): string {
    const keys = Object.keys(s.labels).sort()
    if (!keys.length) { return `/prometheus/${s.name}` }
    const parts = keys.map(k => `[${k}=${s.labels[k]}]`).join('')
    return `/prometheus/${s.name}${parts}`
}

// ─── Text-format parser ───────────────────────────────────────────

/**
 * Parse Prometheus text-exposition format (see
 * https://prometheus.io/docs/instrumenting/exposition_formats/#text-format-details).
 *
 * Handles:
 *   - `# TYPE` says which metrics are counters; other comments are skipped.
 *   - Metric lines WITHOUT labels: `name 42` / `name 42 1700000000000`.
 *   - Metric lines WITH labels: `name{k="v",k2="v2"} 42`.
 *   - Special values: +Inf, -Inf, NaN.
 *   - Escaped label values: \\, \", \n.
 *
 * Keeps parsing on a bad line — Prometheus endpoints occasionally emit
 * malformed metrics, and discarding the entire scrape over one bad row
 * is worse than skipping that row.
 */
export function parsePromText (text: string): PrometheusSample[] {
    const out: PrometheusSample[] = []
    const types = new Map<string, string>()
    const lines = text.split('\n')
    for (const raw of lines) {
        const line = raw.trim()
        if (!line) { continue }
        if (line.startsWith('#')) {
            const [, keyword, name, type] = line.split(/\s+/, 4)
            if (keyword === 'TYPE' && type) { types.set(name, type.toLowerCase()) }
            continue
        }
        const sample = parseMetricLine(line)
        if (sample) { out.push({ ...sample, counter: isCounter(sample.name, types) }) }
    }
    return out
}

/** What `# TYPE` says about a sample; a histogram's or summary's buckets, count and sum are counters too. */
function isCounter (name: string, types: Map<string, string>): boolean | undefined {
    const part = /^(.+)_(bucket|count|sum|total|created)$/.exec(name)
    const own = types.get(name)
    if (own) { return own === 'counter' ? true : own === 'untyped' || own === 'unknown' ? undefined : false }
    const family = part ? types.get(part[1]) : undefined
    if (!family || !part) { return undefined }
    return part[2] !== 'created' && ['counter', 'histogram', 'summary'].includes(family)
}

function parseMetricLine (line: string): PrometheusSample | null {
    // Find the end of the metric name — either `{` (labels follow) or
    // whitespace (no labels, value follows).
    let i = 0
    while (i < line.length && /[a-zA-Z0-9_:]/.test(line[i])) { i += 1 }
    if (i === 0) { return null }
    const name = line.slice(0, i)

    let labels: Record<string, string> = {}
    if (line[i] === '{') {
        const close = findMatchingBrace(line, i)
        if (close < 0) { return null }
        labels = parseLabels(line.slice(i + 1, close))
        i = close + 1
    }

    // Skip whitespace between labels / name and value.
    while (i < line.length && (line[i] === ' ' || line[i] === '\t')) { i += 1 }
    const rest = line.slice(i).trim()
    if (!rest) { return null }

    const parts = rest.split(/\s+/)
    const value = parsePromValue(parts[0])
    if (value === null) { return null }
    const timestampMs = parts[1] ? parseFloat(parts[1]) : undefined
    return { name, labels, value, timestampMs: Number.isFinite(timestampMs) ? timestampMs : undefined }
}

function parsePromValue (raw: string): number | null {
    // Prometheus special-cases these three strings.
    if (raw === '+Inf' || raw === 'Inf' || raw === 'inf') { return Number.POSITIVE_INFINITY }
    if (raw === '-Inf') { return Number.NEGATIVE_INFINITY }
    if (raw === 'NaN' || raw === 'nan') { return Number.NaN }
    const n = parseFloat(raw)
    return Number.isFinite(n) || Number.isNaN(n) ? n : null
}

/**
 * Walk the labels block (contents BETWEEN the braces) and return the
 * key→value map. Values are quoted strings with `\\`, `\"`, `\n`
 * escapes per spec.
 */
function parseLabels (body: string): Record<string, string> {
    const labels: Record<string, string> = {}
    let i = 0
    while (i < body.length) {
        // Skip whitespace + commas between entries.
        while (i < body.length && (body[i] === ',' || body[i] === ' ' || body[i] === '\t')) { i += 1 }
        if (i >= body.length) { break }
        // Read key.
        const keyStart = i
        while (i < body.length && /[a-zA-Z0-9_]/.test(body[i])) { i += 1 }
        if (i === keyStart) { break }
        const key = body.slice(keyStart, i)
        // Skip = and optional whitespace.
        while (i < body.length && (body[i] === ' ' || body[i] === '\t')) { i += 1 }
        if (body[i] !== '=') { break }
        i += 1
        while (i < body.length && (body[i] === ' ' || body[i] === '\t')) { i += 1 }
        if (body[i] !== '"') { break }
        i += 1
        // Read quoted value with escapes.
        let value = ''
        while (i < body.length && body[i] !== '"') {
            if (body[i] === '\\' && i + 1 < body.length) {
                const next = body[i + 1]
                if (next === 'n') { value += '\n' } else if (next === '"') { value += '"' } else if (next === '\\') { value += '\\' } else { value += next }
                i += 2
            } else {
                value += body[i]
                i += 1
            }
        }
        if (body[i] !== '"') { break }
        i += 1
        labels[key] = value
    }
    return labels
}

function findMatchingBrace (line: string, openIdx: number): number {
    // Labels can contain `}` inside quoted values, so a dumb index-of
    // search would truncate those. Walk char-by-char honoring quote state.
    let i = openIdx + 1
    let inQuote = false
    while (i < line.length) {
        const ch = line[i]
        if (inQuote) {
            if (ch === '\\' && i + 1 < line.length) { i += 2; continue }
            if (ch === '"') { inQuote = false }
        } else {
            if (ch === '"') { inQuote = true } else if (ch === '}') { return i }
        }
        i += 1
    }
    return -1
}
