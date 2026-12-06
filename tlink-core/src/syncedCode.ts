import { createHash } from 'crypto'
import { ENCRYPTED_SECRET_PREFIX, isEncryptedSecret } from './secrets'

/**
 * Config values that run something: a local shell's command, arguments and
 * environment, an SSH proxy command, login scripts (text typed into the
 * session), the API client's pre- and post-request scripts. Also SSH
 * settings that give the server a way into this computer: agent forwarding
 * (the server can log in elsewhere with your keys), X11 forwarding (it can
 * open windows and read input) and port forwards. Found under these names in
 * any object (a profile's options, a saved request, a tab inside a workspace
 * or split layout).
 */
export const CODE_FIELDS = ['command', 'args', 'env', 'proxyCommand', 'scripts', 'preScript', 'postScript', 'agentForward', 'x11', 'forwardedPorts'] as const

export interface CodeItem {
    field: typeof CODE_FIELDS[number]
    /**
     * The value as compared: canonical JSON for arrays, `NAME=value` for one
     * environment variable, the server (`{"host":…,"port":…}`) for agent and
     * X11 forwarding.
     */
    text: string
}

/**
 * JSON with object keys sorted, so equal values give equal text. A value
 * still encrypted (one from another computer, which can't be read here) is
 * the same whatever its ciphertext: it's encrypted with a new IV each time
 * that computer saves, and it never runs here anyway (a login script skips
 * it), so a re-encrypted copy isn't something new.
 */
function canonicalJson (value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(',')}]`
    }
    if (value && typeof value === 'object') {
        const entries = Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
        return `{${entries.join(',')}}`
    }
    if (isEncryptedSecret(value)) {
        return JSON.stringify(`${ENCRYPTED_SECRET_PREFIX}…`)
    }
    // undefined has no JSON (JSON.stringify returns undefined despite its type)
    return value === undefined ? 'null' : JSON.stringify(value)
}

/**
 * `field` of the object `node` as code items. Agent and X11 forwarding name
 * the server they're turned on for: one local profile that forwards the
 * agent mustn't make every synced profile that does so look known. Host and
 * port only: a stored profile leaves out values equal to its defaults (port
 * 22, user root, or a profile group's defaults), while the profile checked
 * when it opens has them filled in, so the user wouldn't compare equal.
 */
function itemsOfField (field: CodeItem['field'], node: Record<string, unknown>): CodeItem[] {
    const value = node[field]
    if (field === 'agentForward' || field === 'x11') {
        return value === true ? [{ field, text: canonicalJson({ host: node.host, port: node.port ?? 22 }) }] : []
    }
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
                    items.push(...itemsOfField(field, node as Record<string, unknown>))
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
