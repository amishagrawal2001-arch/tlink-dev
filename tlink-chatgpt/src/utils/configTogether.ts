/*
 * One plan's configuration changes on several devices, shown together for
 * one approval and committed together (AI Chat's Approve all). Approving
 * them one switch at a time let the first switches' undo timers run out
 * while the last card waited (BGP comes up only once both ends of a link
 * are configured, so nothing can be checked and kept before the last one).
 */

/** "a", "a and b", "a, b and c". */
export function joinTitles (titles: string[]): string {
    if (titles.length < 2) {
        return titles[0] ?? ''
    }
    return `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`
}

/**
 * The devices one call changes together: `first`, then the others still
 * left that can take a change now, in order. Only `first` left: [] (the
 * usual one-device call).
 */
export function togetherTitles (first: string, left: string[], usable: (title: string) => boolean): string[] {
    const others = [...new Set(left)].filter(title => title !== first && usable(title))
    return others.length ? [first, ...others] : []
}

export interface TogetherOutcome {
    ok: boolean
    message: string
    data?: unknown
}

export interface TogetherSorted {
    /** Committed and waiting to be confirmed. */
    committed: string[]
    /** Nothing to change there (already configured, or the delete matched nothing). */
    unchanged: string[]
    /** The user cancelled its card (or pressed Stop). */
    declined: string[]
    /** Refused, failed, or never tried. */
    failed: string[]
}

/** Each device's outcome sorted; `committedMarker` is the text only a commit's answer has. */
export function sortTogether (titles: string[], outcomes: Map<string, TogetherOutcome>, committedMarker: string): TogetherSorted {
    const sorted: TogetherSorted = { committed: [], unchanged: [], declined: [], failed: [] }
    for (const title of titles) {
        const outcome = outcomes.get(title)
        if (outcome?.ok) {
            sorted[outcome.message.includes(committedMarker) ? 'committed' : 'unchanged'].push(title)
        } else if ((outcome?.data as { mode?: string } | undefined)?.mode === 'declined') {
            sorted.declined.push(title)
        } else {
            sorted.failed.push(title)
        }
    }
    return sorted
}

/**
 * The model's next step when only some of them were committed: check and
 * keep those, and leave the cancelled ones alone. '' when that isn't the
 * case (all of them committed has its own next step; none needs none).
 */
export function partlyCommittedStep (sorted: TogetherSorted, kind: 'plan' | 'removal'): string {
    const { committed, declined, failed } = sorted
    if (!committed.length || !declined.length && !failed.length) {
        return ''
    }
    const checks = kind === 'plan' ? '["bgp", "links"]' : '["bgp"]'
    const cancelled = declined.length ? ` The user cancelled ${joinTitles(declined)}: don't propose ${declined.length === 1 ? 'it' : 'them'} again unless they ask.` : ''
    return `Committed together on ${joinTitles(committed)}; not on ${joinTitles([...declined, ...failed])}.${cancelled} Now run check_network_health with checks ${checks} and targets ${JSON.stringify(committed)}, then call confirm_config_change for the ones that are fine, or rollback_config_change.`
}

/** Whether a text names this device: its whole name, or the part before the domain. */
function namesDevice (text: string, title: string): boolean {
    const short = /^[\d.]+$/.test(title) ? title : title.split('.')[0]
    return [title, short].some(name => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        return !!name && new RegExp(`(^|[^\\w.-])${escaped}(?![\\w-])`, 'i').test(text)
    })
}

/**
 * The line on a device's card: what the model wrote, unless that is about
 * another device only. One call covers every planned device, and its summary
 * ("Configure interfaces and BGP for switch-1 (AS 65101)") stood on all cards.
 */
export function cardSummary (given: unknown, { title, titles }: { title: string, titles: string[] }, fallback: string): string {
    const summary = typeof given === 'string' ? given.trim() : ''
    const another = titles.some(other => other !== title && namesDevice(summary, other))
    return summary && (!another || namesDevice(summary, title)) ? summary : fallback
}
