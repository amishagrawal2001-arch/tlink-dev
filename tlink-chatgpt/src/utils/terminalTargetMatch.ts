export interface TerminalCandidate {
    id: string
    /** Title, profile name, host, profile id — whatever identifies the tab. */
    fields: string[]
}

export type TerminalMatch =
    | { kind: 'match', id: string }
    | { kind: 'ambiguous', ids: string[] }
    | { kind: 'none' }

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Resolve the agent's select_terminal_target lookup. Tiers, most specific
 * first: exact id, exact field, whole-word field match, substring. The first
 * tier with exactly one hit wins; several hits at that tier are ambiguous
 * rather than "first one". A plain substring search used to pick
 * `core-r10` for "core-r1" — i.e. send commands to the wrong device.
 */
export function matchTerminalTarget (lookup: string, candidates: TerminalCandidate[]): TerminalMatch {
    const wanted = lookup.trim().toLowerCase()
    if (!wanted) {
        return { kind: 'none' }
    }
    const byId = candidates.filter(c => c.id === lookup.trim())
    if (byId.length === 1) {
        return { kind: 'match', id: byId[0].id }
    }
    // Hostname characters (letters, digits, `.`, `-`, `_`) are part of a word.
    const wholeWord = new RegExp(`(^|[^a-z0-9._-])${escapeRegExp(wanted)}($|[^a-z0-9._-])`)
    const tiers: ((field: string) => boolean)[] = [
        field => field === wanted,
        field => wholeWord.test(field),
        field => field.includes(wanted),
    ]
    for (const test of tiers) {
        const hits = candidates.filter(c => c.fields.some(f => f && test(f.toLowerCase())))
        if (hits.length === 1) {
            return { kind: 'match', id: hits[0].id }
        }
        if (hits.length > 1) {
            return { kind: 'ambiguous', ids: hits.map(h => h.id) }
        }
    }
    return { kind: 'none' }
}

export interface TerminalIdentity {
    title: string
    /** The tab's profile type: `local`, `ssh`, `telnet`, `serial`, … */
    profileType?: string
    host?: string
    user?: string
    /** A network port, or a serial device path. */
    port?: string | number
}

const TITLE_MAX_CHARS = 60

/** A title as one plain line: the remote host can put line breaks or bidi controls in it. */
function plainTitle (title: string): string {
    const flat = title
        .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060-\u2069\ufeff]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    return flat.length > TITLE_MAX_CHARS ? `${flat.slice(0, TITLE_MAX_CHARS - 1)}…` : flat
}

/**
 * How a confirmation names a terminal. The title alone can be set by the
 * remote host (OSC 0/2), so add what the tab's own profile says it is:
 * `zsh (local shell)`, `web01 — SSH root@10.0.0.5:22`.
 */
export function describeTerminal (terminal: TerminalIdentity): string {
    const title = plainTitle(terminal.title) || 'unnamed'
    const host = terminal.host?.trim() ?? ''
    const port = String(terminal.port ?? '').trim()
    switch (terminal.profileType) {
        case 'local':
            return `${title} (local shell)`
        case 'ssh': {
            const user = terminal.user?.trim() ?? ''
            return `${title} — SSH ${user ? `${user}@` : ''}${host || 'unknown host'}:${port || '22'}`
        }
        case 'telnet':
            return `${title} — Telnet ${host || 'unknown host'}:${port || '23'}`
        case 'serial':
            return `${title} — Serial ${port || 'port'}`
        case undefined:
        case '':
            return title
        default:
            return `${title} (${terminal.profileType})`
    }
}

/** An open terminal as the agent is told about it. */
export interface OpenTerminal {
    id: string
    title: string
    /** The terminal selected in AI Chat's header: run_terminal_command runs here. */
    selected: boolean
    connected: boolean
}

const LISTED_TERMINALS_MAX = 20

/** `"r1" (id a1b2, selected), "r2" (id c3d4, not connected)`, or `none`. */
export function listOpenTerminals (terminals: OpenTerminal[]): string {
    if (!terminals.length) {
        return 'none'
    }
    const shown = terminals.slice(0, LISTED_TERMINALS_MAX).map(terminal => {
        const notes = [`id ${terminal.id}`, ...terminal.selected ? ['selected'] : [], ...terminal.connected ? [] : ['not connected']]
        return `${JSON.stringify(plainTitle(terminal.title) || 'unnamed')} (${notes.join(', ')})`
    })
    const more = terminals.length - shown.length
    return `${shown.join(', ')}${more > 0 ? `, and ${more} more (list_terminal_targets lists them all)` : ''}`
}

const squash = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '')

// "these switches", "all the devices", "the 4 routers", "each switch", "all of them".
const EVERY_DEVICE = /\b(?:(?:these|those|the|all(?:\s+the)?|every|each|both(?:\s+the)?|my)\s+(?:\d+\s+|open\s+)?(?:switches|routers|devices|boxes|nodes|terminals|firewalls)\b|(?:every|each)\s+(?:switch|router|device|box|node|terminal)\b|all\s+of\s+them\b|everything\b)/i

/** True when the user's message is about the open devices together rather than one of them. */
export function meansEveryDevice (userText: string): boolean {
    return EVERY_DEVICE.test(userText)
}

/**
 * Whether the user named this device: the name is in what they wrote, or
 * one of their device-like words (letters and digits, such as spine-02) is
 * in the name. Compared without punctuation, so spine02 and spine-02 match.
 * A small model also makes names up (a switch model number such as
 * qfx5130 for "check interfaces"); those are in neither.
 */
export function userNamedTarget (lookup: string, userText: string): boolean {
    const name = squash(lookup)
    if (!name) {
        return false
    }
    if (squash(userText).includes(name)) {
        return true
    }
    return userText.split(/\s+/).map(squash).some(word => word.length >= 4 && /\d/.test(word) && name.includes(word))
}

/**
 * The names to leave out of a multi-terminal run so it still runs on the
 * open terminals it names; undefined when it should fail as before. Only
 * names that match no terminal and that the user never typed are left out
 * (a device seen in output, such as an LLDP neighbor): llama3.1 8B added two,
 * got nothing back, and made the output up. Nothing is left out when a name
 * is ambiguous, none matches, or the user named a device that isn't open.
 */
export function skippableTargets (
    lookups: string[],
    kindOf: (lookup: string) => TerminalMatch['kind'],
    userNamed: (lookup: string) => boolean,
): string[] | undefined {
    const kinds = lookups.map(kindOf)
    if (kinds.includes('ambiguous') || !kinds.includes('match')) {
        return undefined
    }
    const unknown = lookups.filter((_, index) => kinds[index] === 'none')
    if (!unknown.length || unknown.some(userNamed)) {
        return undefined
    }
    return unknown
}
