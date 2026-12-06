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
