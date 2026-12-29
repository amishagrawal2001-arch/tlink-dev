/**
 * Reading telemetry paths. They look like
 * `/interfaces/interface[name=et-0/0/1]/state/counters/in-octets` (gNMI),
 * `/snmp/ifHCInOctets[ifIndex=513]` or
 * `/prometheus/node_cpu_seconds_total[cpu=0][mode=idle]`. A key's value may
 * hold slashes (interface names do), so a path is never split on `/` alone.
 */

/** One `[key=value]` of a path. */
export interface PathKey {
    name: string
    value: string
}

/** A path's segments with their keys: `interface[name=et-0/0/1]`. */
export function pathSegments (path: string): string[] {
    const segments: string[] = []
    let current = ''
    let depth = 0
    for (const ch of path) {
        if (ch === '[') {
            depth++
        } else if (ch === ']') {
            depth = Math.max(0, depth - 1)
        } else if (ch === '/' && !depth) {
            if (current) { segments.push(current) }
            current = ''
            continue
        }
        current += ch
    }
    if (current) { segments.push(current) }
    return segments
}

/** `interface[name=et-0/0/1]` → `interface`. */
function segmentName (segment: string): string {
    return segment.split('[', 1)[0]
}

/** Every `[key=value]` of a path or segment, in order. Goes over the path once, whatever a device sends. */
export function pathKeys (path: string): PathKey[] {
    const keys: PathKey[] = []
    const add = (start: number, end: number): void => {
        const inside = path.slice(start, end)
        const equals = inside.indexOf('=')
        if (equals > 0) { keys.push({ name: inside.slice(0, equals), value: inside.slice(equals + 1) }) }
    }
    let start = 0
    let depth = 0
    for (let i = 0; i < path.length; i++) {
        if (path[i] === '[') {
            if (!depth++) { start = i + 1 }
        } else if (path[i] === ']' && depth && !--depth) {
            add(start, i)
        }
    }
    // A value with a bracket of its own that isn't closed: `[k=x[y]`.
    const end = depth ? path.indexOf(']', start) : -1
    if (end > 0) { add(start, end) }
    return keys
}

/** What a path is of: `et-0/0/1`. A bare number says little, so it comes with the key before it: `et-0/0/1 · 3`. */
export function lastKeyLabel (path: string): string | null {
    const values = pathKeys(path).map(k => k.value)
    const last = values.pop()
    if (last === undefined) { return null }
    const before = values.pop()
    return before && /^\d+$/.test(last) ? `${before} · ${last}` : last
}

/** The last segment without its keys: `in-octets`. */
export function leafName (path: string): string {
    const segments = pathSegments(path)
    return segments.length ? segmentName(segments[segments.length - 1]) : ''
}

/** Names that say little without what they are of. */
const VAGUE_LEAF = /^(instant|avg|min|max|used|free|reserved|physical|available|utilized|total|value|state|status|enabled)$/i

/** What a chart of the path is called: `in-octets`, but `memory used` and not just `used`. */
export function shortName (path: string): string {
    const leaf = leafName(path)
    if (!VAGUE_LEAF.test(leaf)) { return leaf }
    const of = pathSegments(path).slice(0, -1).reverse().find(s => !/^(state|config)$/.test(segmentName(s)))
    // An element with keys is named by them already.
    return of && !pathKeys(of).length ? `${segmentName(of)} ${leaf}` : leaf
}

/** The path without its last segment. */
export function parentPath (path: string): string {
    const segments = pathSegments(path)
    return segments.length > 1 ? '/' + segments.slice(0, -1).join('/') : path
}

/** The path without keys. Paths that differ only in keys are the same metric of several components. */
export function metricOf (path: string): string {
    return '/' + pathSegments(path).map(segmentName).join('/')
}

/** A YANG module or origin in front of a name (`openconfig-interfaces:interfaces`) doesn't change what it names. */
function bareName (segment: string): string {
    return segmentName(segment).replace(/^[A-Za-z][\w.-]*:/, '')
}

/** `openconfig:/interfaces` names what `/interfaces` does, and a device may answer with either. */
function withoutOrigin (segments: string[]): string[] {
    return segments[0]?.endsWith(':') ? segments.slice(1) : segments
}

/** Whether `path` is what a subscription to `subscribed` delivers: the same names, and the same keys where it gives any (`*` is any). */
export function pathUnder (subscribed: string, path: string): boolean {
    const wanted = withoutOrigin(pathSegments(subscribed))
    if (wanted.some(s => s === '...')) {
        return true
    }
    const have = withoutOrigin(pathSegments(path))
    return wanted.length <= have.length && wanted.every((segment, i) => {
        const name = bareName(segment)
        if (name !== '*' && name !== '' && name !== bareName(have[i])) {
            return false
        }
        const keys = pathKeys(have[i])
        return pathKeys(segment).every(k => k.value === '*' || keys.some(h => h.name === k.name && h.value === k.value))
    })
}

/** et-0/0/2 before et-0/0/10. */
export function naturalCompare (a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

/** Segments that say nothing about what a leaf means. */
const DULL = new Set(['state', 'config'])

/**
 * A short name for each metric that still tells them apart: `in-pkts` when
 * it's the only one, `cpu/utilization/instant` next to `temperature/instant`.
 */
export function metricLabels (metrics: string[]): Map<string, string> {
    const labels = new Map<string, string>()
    let open = metrics.map(metric => {
        const segments = pathSegments(metric)
        return { metric, words: segments.filter((s, i) => i === segments.length - 1 || !DULL.has(s)) }
    })
    for (let length = 1; open.length; length++) {
        const uses = new Map<string, number>()
        const tail = (words: string[]) => words.slice(-length).join('/')
        for (const { words } of open) { uses.set(tail(words), (uses.get(tail(words)) ?? 0) + 1) }
        open = open.filter(({ metric, words }) => {
            const unique = uses.get(tail(words)) === 1
            if (unique || length >= words.length) {
                // Only `config` and `state` differ: the whole path is the only honest name.
                labels.set(metric, unique ? tail(words) : metric)
                return false
            }
            return true
        })
    }
    return labels
}

/**
 * What to call each component of one metric: its key values, without those
 * that are the same everywhere (`et-0/0/1`, `cpu0 · idle`).
 */
export function componentLabels (paths: string[]): Map<string, string> {
    const keys = paths.map(p => pathKeys(p).map(k => k.value))
    const same = keys.length > 1
        ? (keys[0] ?? []).map((value, i) => keys.every(k => k.length === keys[0].length && k[i] === value))
        : []
    return new Map(paths.map((path, n) => {
        const at = keys[n].findIndex((_, i) => !same[i])
        const own = keys[n].filter((_, i) => !same[i])
        // As in lastKeyLabel(): the lanes of the only transceiver are more than "0" and "1".
        if (own.length === 1 && at > 0 && /^\d+$/.test(own[0])) { own.unshift(keys[n][at - 1]) }
        return [path, own.join(' · ') || keys[n].join(' · ') || pathSegments(path).slice(-2).map(segmentName).join('/')]
    }))
}
