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
