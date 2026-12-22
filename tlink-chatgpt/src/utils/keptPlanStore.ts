// The underlay AI Chat applied from discover_topology's plan and the user
// kept, saved by device as the delete lines that take it out again. Before,
// it lived only in the chat tab: after an app restart (an update) "remove the
// underlay" got the model's own delete lines, which left the export policy
// behind. A device leaves once a kept change deleted all of its lines, or a
// delete found the configuration gone already.
import { GENERAL_DEVICE_KEY } from './conversationStore'

export interface KeptPlanEntry {
    /** The device, as deviceConversationKey gives it ('general': a terminal with no host or profile). */
    deviceKey: string
    /** Its terminal's title when it was kept: finds a 'general' device again. */
    terminal: string
    /** The delete lines that remove what is still on it. */
    lines: string[]
    keptAt: number
}

// Most devices kept in the file.
const MAX_ENTRIES = 200

const isString = (value: unknown): value is string => typeof value === 'string'

/** The saved entries, each checked field by field; anything else is dropped. */
export function parseKeptPlans (saved: unknown): KeptPlanEntry[] {
    if (!Array.isArray(saved)) {
        return []
    }
    return saved.flatMap(value => {
        const item = value as Record<string, unknown> | null
        if (!item || typeof item !== 'object' || !isString(item.deviceKey) || !item.deviceKey || !isString(item.terminal)
            || !Array.isArray(item.lines) || !item.lines.every(isString) || typeof item.keptAt !== 'number') {
            return []
        }
        const lines = item.lines.map(line => line.trim()).filter(line => /^delete\s/.test(line))
        return lines.length ? [{ deviceKey: item.deviceKey, terminal: item.terminal, lines, keptAt: item.keptAt }] : []
    })
}

function sameDevice (a: Pick<KeptPlanEntry, 'deviceKey' | 'terminal'>, b: Pick<KeptPlanEntry, 'deviceKey' | 'terminal'>): boolean {
    return a.deviceKey === GENERAL_DEVICE_KEY || b.deviceKey === GENERAL_DEVICE_KEY
        ? a.deviceKey === b.deviceKey && a.terminal === b.terminal
        : a.deviceKey === b.deviceKey
}

/** The file's new contents: `entry` in place of what was saved for its device, or that removed when it has no lines. */
export function withKeptPlanEntry (saved: unknown, entry: KeptPlanEntry): KeptPlanEntry[] {
    const rest = parseKeptPlans(saved).filter(item => !sameDevice(item, entry))
    return entry.lines.length ? [...rest, entry].slice(-MAX_ENTRIES) : rest
}

/**
 * The saved delete lines for the terminals open now, by each one's title now
 * (an SSH tab renamed since still matches by its host). Devices with no open
 * terminal stay in the file for later.
 */
export function keptPlansFor (saved: unknown, terminals: { title: string, deviceKey: string }[]): Map<string, string[]> {
    const kept = new Map<string, string[]>()
    for (const entry of parseKeptPlans(saved)) {
        const terminal = terminals.find(item => sameDevice({ deviceKey: item.deviceKey, terminal: item.title }, entry))
        if (terminal && !kept.has(terminal.title)) {
            kept.set(terminal.title, entry.lines)
        }
    }
    return kept
}
