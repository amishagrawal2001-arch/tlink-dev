/**
 * Left-dock icon groups: what the saved config means, and their clean-up.
 * Pure functions, so the app root's dock code can be tested without Angular.
 */

function isSameGroupList (groups: string[][], expected: string[][]): boolean {
    return groups.length === expected.length && groups.every((group, i) =>
        Array.isArray(group)
        && group.length === expected[i].length
        && group.every((item, j) => item === expected[i][j]))
}

/**
 * The groups to show, from the saved config:
 * - `leftDockGroups`: the saved groups (defaults to [], like "never set");
 * - `leftDockGroup`: the flat list saved alongside them, which defaults to
 *   the default group. Only it tells "every group was removed" (an empty
 *   list) from "never set" (the default).
 * A saved group equal to the old default (`legacyDefaultGroup`) is replaced
 * by the current default.
 */
export function savedLeftDockGroups (
    saved: { groups?: unknown, flat?: unknown },
    defaults: { group: string[], legacyGroup: string[] },
): string[][] {
    const { groups, flat } = saved
    let raw: string[][] = [defaults.group]
    if (Array.isArray(groups) && groups.length) {
        raw = groups as string[][]
    } else if (Array.isArray(flat)) {
        raw = flat.length ? [flat as string[]] : []
    }
    return isSameGroupList(raw, [defaults.legacyGroup]) ? [defaults.group] : raw
}

/**
 * Groups as the dock shows them: only known icons, each icon in one group,
 * icons in dock order, no single-icon groups, groups ordered by their first
 * icon's place in the dock.
 */
export function normalizeLeftDockGroups (groups: unknown[], known: Iterable<string>, order: string[]): string[][] {
    const knownIds = new Set(known)
    const indexOf = new Map(order.map((id, index) => [id, index]))
    const rank = (id: string) => indexOf.get(id) ?? Number.MAX_SAFE_INTEGER
    const seen = new Set<string>()
    const normalized: string[][] = []
    for (const group of groups) {
        if (!Array.isArray(group)) {
            continue
        }
        const cleaned: string[] = []
        for (const item of group) {
            if (typeof item !== 'string' || !knownIds.has(item) || seen.has(item)) {
                continue
            }
            cleaned.push(item)
            seen.add(item)
        }
        cleaned.sort((a, b) => rank(a) - rank(b))
        // A single icon isn't a group.
        if (cleaned.length >= 2) {
            normalized.push(cleaned)
        }
    }
    normalized.sort((a, b) => Math.min(...a.map(rank)) - Math.min(...b.map(rank)))
    return normalized
}
