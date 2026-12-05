import { GnmiNotification } from '../api/interfaces'

/**
 * Reading gnmic's JSON output into notifications. Pure functions, shared
 * by Subscribe (one document per event) and Get (one document per call),
 * and testable without gnmic or a device.
 */

/** Data a Get asks for (gnmic `--type`). */
export type GnmiGetDataType = 'ALL' | 'CONFIG' | 'STATE' | 'OPERATIONAL'

/**
 * Concatenate a prefix and a relative path with exactly one `/` between
 * them, tolerating leading/trailing slashes on either side.
 */
export function joinGnmiPath (prefix: string, rel: string): string {
    const p = prefix.replace(/\/+$/, '')
    const r = String(rel).replace(/^\/+/, '')
    if (!p) { return '/' + r }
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
    if (event.name === 'sync' || event.sync === true || event.tags?.event === 'sync') {
        return { sync: true, notifications }
    }

    const ts = Number(event.timestamp) || Date.now() * 1_000_000
    const rawPrefix = String(event.prefix ?? '').replace(/^\/+/, '')
    const prefix = rawPrefix ? '/' + rawPrefix : ''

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

/** The `gnmic … get` arguments after the connection flags. */
export function getArgs (paths: string[], dataType: GnmiGetDataType): string[] {
    return [
        'get',
        ...paths.flatMap(path => ['--path', path]),
        '--type', dataType,
        '--format', 'json',
    ]
}
