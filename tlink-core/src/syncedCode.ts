import { createHash } from 'crypto'

/**
 * Config values that run something: a local shell's command, arguments and
 * environment, an SSH proxy command, login scripts (text typed into the
 * session), the API client's pre- and post-request scripts. Found under
 * these names in any object (a profile's options, a saved request, a tab
 * inside a workspace or split layout).
 */
export const CODE_FIELDS = ['command', 'args', 'env', 'proxyCommand', 'scripts', 'preScript', 'postScript'] as const

export interface CodeItem {
    field: typeof CODE_FIELDS[number]
    /** The value as compared: canonical JSON for arrays, `NAME=value` for one environment variable. */
    text: string
}

/** JSON with object keys sorted, so equal values give equal text. */
function canonicalJson (value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(',')}]`
    }
    if (value && typeof value === 'object') {
        const entries = Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
        return `{${entries.join(',')}}`
    }
    // undefined has no JSON (JSON.stringify returns undefined despite its type)
    return value === undefined ? 'null' : JSON.stringify(value)
}

function itemsOfField (field: CodeItem['field'], value: unknown): CodeItem[] {
    if (field === 'env') {
        // One item per variable: a profile's environment can be merged with
        // defaults, so the whole object may differ where a variable doesn't.
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return []
        }
        return Object.entries(value as Record<string, unknown>)
            .filter(([, v]) => v !== null && v !== undefined && v !== '')
            .map(([name, v]) => ({ field, text: `${name}=${String(v)}` }))
    }
    if (typeof value === 'string') {
        return value.trim() ? [{ field, text: value }] : []
    }
    if (Array.isArray(value)) {
        return value.length ? [{ field, text: canonicalJson(value) }] : []
    }
    return []
}

/** Every code item anywhere inside `value`. */
export function codeItems (value: unknown): CodeItem[] {
    const items: CodeItem[] = []
    const walk = (node: unknown, depth: number) => {
        if (!node || typeof node !== 'object' || depth > 64) {
            return
        }
        if (!Array.isArray(node)) {
            for (const field of CODE_FIELDS) {
                if (Object.prototype.hasOwnProperty.call(node, field)) {
                    items.push(...itemsOfField(field, (node as Record<string, unknown>)[field]))
                }
            }
        }
        for (const child of Object.values(node as Record<string, unknown>)) {
            walk(child, depth + 1)
        }
    }
    walk(value, 0)
    return items
}

/** Stored instead of the value itself, which can hold a secret (an environment variable). */
export function codeFingerprint (item: CodeItem): string {
    return createHash('sha256').update(`${item.field}\0${item.text}`).digest('hex')
}

/**
 * The code items in config `after` that weren't anywhere in config `before`
 * (a config sync download): what this computer hasn't run before.
 */
export function newCodeFingerprints (before: unknown, after: unknown): string[] {
    const known = new Set(codeItems(before).map(codeFingerprint))
    return [...new Set(codeItems(after).map(codeFingerprint))].filter(fingerprint => !known.has(fingerprint))
}
