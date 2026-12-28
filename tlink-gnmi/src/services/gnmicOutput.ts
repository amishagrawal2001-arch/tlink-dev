import { GnmiEncoding, GnmiNotification, GnmiSetChange, GnmiSetResult, GnmiStreamMode } from '../api/interfaces'

/**
 * Reading gnmic's JSON output into notifications. Pure functions, shared
 * by Subscribe (one document per event) and Get (one document per call),
 * and testable without gnmic or a device.
 */

/** Data a Get asks for (gnmic `--type`). */
export type GnmiGetDataType = 'ALL' | 'CONFIG' | 'STATE' | 'OPERATIONAL'

/** `juniper:/system`: a path of a model other than the usual one. */
const ORIGIN = /^[\w.-]+:\//

/**
 * Concatenate a prefix and a relative path with exactly one `/` between
 * them, tolerating leading/trailing slashes on either side.
 */
export function joinGnmiPath (prefix: string, rel: string): string {
    const p = prefix.replace(/\/+$/, '')
    const r = String(rel).replace(/^\/+/, '')
    if (!p) { return ORIGIN.test(r) ? r : '/' + r }
    if (!r) { return p }
    return `${p}/${r}`
}

/**
 * One gnmic event (`--format json` or `--format event`): its updates and
 * deletes as notifications, or `sync` for a sync_response.
 */
// gnmic's documents vary by version and format; read them loosely.
// eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/explicit-module-boundary-types
export function notificationsFromEvent (event: any, targetName: string): { sync: boolean, notifications: GnmiNotification[] } {
    const notifications: GnmiNotification[] = []
    if (!event || typeof event !== 'object') {
        return { sync: false, notifications }
    }

    // sync_response is variously tagged across formats.
    if (event['sync-response'] === true || event.name === 'sync' || event.sync === true || event.tags?.event === 'sync') {
        return { sync: true, notifications }
    }

    const ts = Number(event.timestamp) || Date.now() * 1_000_000
    const prefix = event.prefix ? joinGnmiPath('', String(event.prefix)) : ''

    // Shape A — `--format json` with prefix + updates[].
    if (Array.isArray(event.updates)) {
        for (const upd of event.updates) {
            // Prefer values entry keyed by upd.Path; fall back to the first
            // entry when the key doesn't match (some Juniper builds emit the
            // values map with a slightly different key than Path).
            const values = upd?.values ?? {}
            const valueEntries = Object.entries(values)
            if (!valueEntries.length && upd?.val !== undefined) {
                // Some gnmic versions emit `val` directly on the update.
                const path = joinGnmiPath(prefix, upd.Path ?? upd.path ?? '')
                notifications.push({ timestampNs: ts, path, value: upd.val, kind: 'update', target: targetName })
                continue
            }
            for (const [key, value] of valueEntries) {
                // The values-map key may be a relative path repeat of
                // upd.Path, or (rarely) a different sub-leaf. Trust upd.Path
                // as the canonical path when present.
                const path = joinGnmiPath(prefix, upd.Path ?? upd.path ?? key)
                notifications.push({ timestampNs: ts, path, value, kind: 'update', target: targetName })
            }
        }
    } else if (event.values && typeof event.values === 'object') {
        // Shape B — `--format event` with a flat values map keyed by the
        // fully-resolved path.
        for (const [path, value] of Object.entries(event.values)) {
            notifications.push({ timestampNs: ts, path, value, kind: 'update', target: targetName })
        }
    }

    // Deletes — shape is the same in both formats.
    if (Array.isArray(event.deletes)) {
        for (const p of event.deletes) {
            notifications.push({ timestampNs: ts, path: joinGnmiPath(prefix, String(p)), value: null, kind: 'delete', target: targetName })
        }
    }
    return { sync: false, notifications }
}

/**
 * A `gnmic get --format json` response: one notification document, or an
 * array of them (one per path, or per target). Throws when it isn't JSON.
 */
export function parseGetResponse (raw: string, targetName: string): GnmiNotification[] {
    const text = raw.trim()
    if (!text) {
        return []
    }
    // eslint-disable-next-line @typescript-eslint/init-declarations
    let parsed: unknown
    try {
        parsed = JSON.parse(text)
    } catch {
        throw new Error(`Get response was not JSON: ${text.slice(0, 200)}`)
    }
    const events = Array.isArray(parsed) ? parsed : [parsed]
    return events.flatMap(event => notificationsFromEvent(event, targetName).notifications)
}

/** gnmic's config file for several subscriptions, each with its own mode and interval. */
export function streamsConfig (streams: { name: string, path: string, streamMode: GnmiStreamMode, sampleIntervalSec: number }[]): object {
    return { subscriptions: Object.fromEntries(streams.map(s => [s.name, {
        paths: [s.path],
        mode: 'stream',
        'stream-mode': s.streamMode.toLowerCase().replace('_', '-'),
        ...s.streamMode === 'SAMPLE' ? { 'sample-interval': `${Math.max(1, Math.round(s.sampleIntervalSec))}s` } : {},
    }])) }
}

/** The `gnmic … get` arguments after the connection flags. */
export function getArgs (paths: string[], dataType: GnmiGetDataType): string[] {
    return [
        'get',
        ...paths.flatMap(path => ['--path', path]),
        '--type', dataType,
        '--format', 'json',
    ]
}

/**
 * The value a user typed for a Set: JSON when it parses (`"text"`, `1500`,
 * `true`, `{"mtu": 9000}`), otherwise the text itself as a string, so a
 * plain description doesn't need quotes. Surrounding whitespace is
 * dropped in both cases.
 */
export function parseSetValue (text: string): unknown {
    const trimmed = text.trim()
    try {
        return JSON.parse(trimmed)
    } catch {
        return trimmed
    }
}

/**
 * Checks Set changes before anything is sent: every change needs a path
 * starting with `/`, and updates and replaces need a value. Returns the
 * changes with their paths trimmed; throws a message for the user.
 */
export function validateSetChanges (changes: GnmiSetChange[]): GnmiSetChange[] {
    if (!changes.length) {
        throw new Error('Nothing to change.')
    }
    return changes.map(change => {
        const path = change.path.trim()
        if (!path.startsWith('/') || path === '/') {
            throw new Error(`Enter a full path that starts with / (got "${change.path}").`)
        }
        if (!['update', 'replace', 'delete'].includes(change.op)) {
            throw new Error(`Unknown change "${change.op}".`)
        }
        if (change.op !== 'delete' && (change.value === undefined || change.value === '')) {
            throw new Error(`Enter the new value for ${path}.`)
        }
        return change.op === 'delete' ? { op: 'delete', path } : { op: change.op, path, value: change.value }
    })
}

/**
 * The `gnmic … set` arguments after the connection flags. Values go as
 * JSON (the request uses a JSON encoding), so a string arrives as a
 * string and `1500` as a number.
 */
export function setArgs (changes: GnmiSetChange[]): string[] {
    const args = ['set']
    for (const change of changes) {
        if (change.op === 'delete') {
            args.push('--delete', change.path)
        } else {
            args.push(`--${change.op}-path`, change.path, `--${change.op}-value`, JSON.stringify(change.value))
        }
    }
    args.push('--format', 'json')
    return args
}

/**
 * A `gnmic set --format json` response: `{ results: [{ operation, path }],
 * timestamp }`, or an array of those (one per target).
 */
export function parseSetResponse (raw: string): GnmiSetResult {
    const text = raw.trim()
    // eslint-disable-next-line @typescript-eslint/init-declarations
    let parsed: unknown
    try {
        parsed = JSON.parse(text)
    } catch {
        throw new Error(`Set response was not JSON: ${text.slice(0, 200)}`)
    }
    const doc = (Array.isArray(parsed) ? parsed[0] : parsed) as { results?: { operation?: string, path?: string }[], timestamp?: number } | undefined
    return {
        results: (doc?.results ?? []).map(r => ({
            op: String(r.operation ?? '').toLowerCase(),
            path: joinGnmiPath('', String(r.path ?? '')),
        })),
        timestampNs: typeof doc?.timestamp === 'number' ? doc.timestamp : undefined,
    }
}

/**
 * The encoding a Set is sent with. Values are JSON, so JSON when the
 * profile asks for it and JSON_IETF otherwise (PROTO, ASCII and BYTES
 * can't carry a JSON value).
 */
export function setEncoding (profileEncoding: GnmiEncoding | undefined): 'JSON' | 'JSON_IETF' {
    return profileEncoding === 'JSON' ? 'JSON' : 'JSON_IETF'
}

/** The gRPC status code and the device's reason in a gnmic error, if it printed them. */
export function gnmicRpcError (message: string): { code: string, desc: string } | null {
    const match = /code = (\w+) desc = (.+)/.exec(message)
    return match ? { code: match[1], desc: match[2].trim() } : null
}

/**
 * gnmic's error for a refused Set, as one sentence: the gRPC code and the
 * device's own reason when gnmic printed them, otherwise its last line.
 */
export function describeSetError (message: string): string {
    const rpc = gnmicRpcError(message)
    if (rpc) {
        return `The device refused the change (${rpc.code}): ${rpc.desc}`
    }
    const lines = message.trim().split('\n').filter(line => line.trim() && line.trim() !== 'Error: one or more requests failed')
    return lines.at(-1)?.trim() ?? message.trim()
}
