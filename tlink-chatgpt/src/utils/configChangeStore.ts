// Configuration-change cards saved across restarts. A change committed with an
// automatic rollback keeps counting down on the device while AI Chat is closed;
// its card comes back with the time left, and Keep change / Roll back now work
// again once its terminal is open.
import { ConfigPlatform, eosSessionName } from './cliConfig'

export type ConfigChangeStatus = 'checking' | 'awaiting-approval' | 'committing' | 'pending-confirm' | 'confirming' | 'rolling-back' | 'confirmed' | 'rolled-back' | 'expired' | 'cancelled' | 'failed' | 'no-change' | 'unprotected'

const STATUSES: ConfigChangeStatus[] = ['checking', 'awaiting-approval', 'committing', 'pending-confirm', 'confirming', 'rolling-back', 'confirmed', 'rolled-back', 'expired', 'cancelled', 'failed', 'no-change', 'unprotected']
const PLATFORMS: ConfigPlatform[] = ['junos', 'eos', 'ios', 'nxos', 'iosxr']

/** Who kept or rolled back a change: the user's button, the agent's tool, or the device's own timer. */
export type ConfigChangeSettledBy = 'user' | 'agent' | 'device'
const SETTLED_BY: ConfigChangeSettledBy[] = ['user', 'agent', 'device']

/** What is saved of a change (no terminal, no running configuration). */
export interface StoredConfigChange {
    id: string
    /** The device, as deviceConversationKey gives it: finds its terminal again. */
    deviceKey: string
    terminal: string
    platform: ConfigPlatform
    mode: 'shell' | 'cli'
    lines: string[]
    summary: string
    diff: string
    diffLines: { text: string, kind: string }[]
    stats?: string
    checkMessages: string
    status: ConfigChangeStatus
    minutes: number
    createdAt: number
    deadline?: number
    session?: string
    note?: string
    /** When it was kept or rolled back, and by whom. */
    settledAt?: number
    settledBy?: ConfigChangeSettledBy
    collapsed?: boolean
    /** The window showing the card, so a second window doesn't show it too. */
    owner?: ConfigChangeOwner
}

/**
 * A window: its renderer process and the app's main process. After the app
 * restarts every card is free again, even if a process id was reused.
 */
export interface ConfigChangeOwner {
    pid: number
    app: number
}

// Most finished cards kept in the file.
const MAX_FINISHED = 20

const isString = (value: unknown): value is string => typeof value === 'string'
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/**
 * A saved change, checked field by field; null if it isn't one. The EOS
 * session name is made from the id again: it is typed into the device.
 */
export function parseStoredConfigChange (value: unknown): StoredConfigChange | null {
    const item = value as Record<string, unknown> | null
    if (!item || typeof item !== 'object') {
        return null
    }
    const { id, deviceKey, terminal, platform, mode, lines, status, minutes, createdAt } = item
    if (!isString(id) || !/^[a-z0-9]{1,12}$/i.test(id) || !isString(deviceKey) || !isString(terminal)
        || !PLATFORMS.includes(platform as ConfigPlatform) || (mode !== 'shell' && mode !== 'cli')
        || !Array.isArray(lines) || !lines.every(isString) || !STATUSES.includes(status as ConfigChangeStatus)
        || !isNumber(minutes) || !isNumber(createdAt)) {
        return null
    }
    const diffLines = Array.isArray(item.diffLines)
        ? item.diffLines.filter((line): line is { text: string, kind: string } => isString(line?.text) && isString(line?.kind))
        : []
    return {
        id,
        deviceKey,
        terminal,
        platform: platform as ConfigPlatform,
        mode,
        lines,
        summary: isString(item.summary) ? item.summary : '',
        diff: isString(item.diff) ? item.diff : '',
        diffLines,
        ...isString(item.stats) ? { stats: item.stats } : {},
        checkMessages: isString(item.checkMessages) ? item.checkMessages : '',
        status: status as ConfigChangeStatus,
        minutes,
        createdAt,
        ...isNumber(item.deadline) ? { deadline: item.deadline } : {},
        ...platform === 'eos' ? { session: eosSessionName(id) } : {},
        ...isString(item.note) ? { note: item.note } : {},
        ...isNumber(item.settledAt) ? { settledAt: item.settledAt } : {},
        ...SETTLED_BY.includes(item.settledBy as ConfigChangeSettledBy) ? { settledBy: item.settledBy as ConfigChangeSettledBy } : {},
        ...typeof item.collapsed === 'boolean' ? { collapsed: item.collapsed } : {},
        ...isNumber((item.owner as ConfigChangeOwner | undefined)?.pid) && isNumber((item.owner as ConfigChangeOwner).app)
            ? { owner: { pid: (item.owner as ConfigChangeOwner).pid, app: (item.owner as ConfigChangeOwner).app } }
            : {},
    }
}

function clock (time: number): string {
    return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** Where to check on the device what happened to a change. */
function checkOnDevice (platform: ConfigPlatform): string {
    switch (platform) {
        case 'eos':
            return '`show configuration sessions` and the running configuration'
        case 'ios':
            return '`show archive config rollback timer` and the running configuration'
        case 'nxos':
        case 'iosxr':
            return '`show configuration commit list` and the running configuration'
        default:
            return '`show system commit`'
    }
}

/**
 * A saved change as it stands after AI Chat restarted. A committed change
 * still within its time waits for Keep change again; once the time is up the
 * device has rolled it back. One that was waiting for approval lost its
 * session with the terminal, so nothing was committed. One caught in the
 * middle of a step can't be known from here: check on the device.
 */
export function restoredConfigChange (stored: StoredConfigChange, now: number): StoredConfigChange {
    const restored = { ...stored }
    delete restored.owner
    const left = (stored.deadline ?? 0) - now
    switch (stored.status) {
        case 'pending-confirm':
            if (left > 0) {
                restored.note = `${stored.terminal} still rolls it back by itself at ${clock(stored.deadline!)} unless you click Keep change.`
                if (stored.platform === 'nxos') {
                    restored.note += ' If its terminal was closed meanwhile, NX-OS has rolled it back already (leaving the configuration session does that).'
                }
            } else {
                restored.status = 'expired'
                restored.settledAt = stored.deadline
                restored.settledBy = 'device'
                restored.note = `Not confirmed within ${stored.minutes} minute${stored.minutes === 1 ? '' : 's'} (AI Chat was closed), so ${stored.terminal} rolled it back by itself.`
            }
            break
        case 'checking':
        case 'awaiting-approval':
            restored.status = 'cancelled'
            restored.note = stored.platform === 'eos' && stored.session
                ? `AI Chat closed before it was approved, so nothing was committed. If \`show configuration sessions\` on ${stored.terminal} still lists ${stored.session}, \`configure session ${stored.session} abort\` removes it.`
                : stored.platform === 'nxos' || stored.platform === 'iosxr'
                    ? `AI Chat closed before it was approved, so nothing was committed. If ${stored.terminal} is still in configuration mode, \`abort\` there throws the lines away.`
                    : 'AI Chat closed before it was approved, so nothing was committed.'
            break
        case 'committing':
        case 'confirming':
        case 'rolling-back': {
            const step = stored.status === 'committing' ? 'committing' : stored.status === 'confirming' ? 'confirming' : 'rolling back'
            restored.status = 'failed'
            restored.note = `AI Chat closed while ${step} it. Check on ${stored.terminal} with ${checkOnDevice(stored.platform)}.`
            break
        }
        default:
            break
    }
    // An open card stays unfolded; a finished one keeps how the user left it.
    if (restored.status === 'pending-confirm') {
        delete restored.collapsed
    }
    return restored
}

/**
 * The saved changes this window shows: those no other open window of this
 * app shows. `alive` tells whether a window's process still runs.
 */
export function claimConfigChanges (saved: unknown, me: ConfigChangeOwner, alive: (pid: number) => boolean): StoredConfigChange[] {
    const items = Array.isArray(saved) ? saved.map(parseStoredConfigChange).filter((item): item is StoredConfigChange => !!item) : []
    return items.filter(({ owner }) => !owner || owner.app !== me.app || owner.pid === me.pid || !alive(owner.pid))
}

/**
 * The file's new contents: other windows' changes as they are, then this
 * window's (`ours`), marked as its own. `known` holds every id this window
 * showed, so a card it removed (dismissed, cleared) leaves the file too.
 * Keeps every open change and the newest finished ones.
 */
export function mergeConfigChanges (saved: unknown, ours: StoredConfigChange[], window: { known: ReadonlySet<string>, me: ConfigChangeOwner, isOpen: (status: ConfigChangeStatus) => boolean }): StoredConfigChange[] {
    const { known, me, isOpen } = window
    const others = (Array.isArray(saved) ? saved.map(parseStoredConfigChange) : [])
        .filter((item): item is StoredConfigChange => !!item && !known.has(item.id))
    const all = [...others, ...ours.map(item => ({ ...item, owner: { ...me } }))]
    const finished = all.filter(item => !isOpen(item.status)).sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_FINISHED)
    return all.filter(item => isOpen(item.status) || finished.includes(item))
}

/** Who did it, as the agent is told. */
function settledByWhom (change: Pick<StoredConfigChange, 'status' | 'settledBy'>): string {
    const kept = change.status === 'confirmed'
    switch (change.settledBy) {
        case 'user':
            return kept ? 'the user clicked Keep change' : 'the user clicked Roll back now'
        case 'agent':
            return kept ? 'you confirmed it' : 'you rolled it back'
        default:
            return ''
    }
}

/**
 * What confirm_config_change (`keep`) or rollback_config_change finds when
 * the change no longer waits for either: it may be done already (the user
 * clicked Keep change while the agent was checking), or it was never
 * committed. Null while a step on it is still running, or while it waits.
 * Without this the agent was told only "no unconfirmed change" and guessed
 * what had happened from the device's commit history.
 */
export function settledConfigChangeAnswer (
    change: Pick<StoredConfigChange, 'terminal' | 'status' | 'note' | 'settledAt' | 'settledBy'>,
    action: 'keep' | 'rollback',
): { ok: boolean, message: string } | null {
    const { terminal } = change
    const at = change.settledAt ? ` at ${clock(change.settledAt)}` : ''
    const who = settledByWhom(change)
    const byWhom = who ? ` (${who})` : ''
    const keep = action === 'keep'
    switch (change.status) {
        case 'confirmed':
            return keep
                ? { ok: true, message: `Already kept: the change on ${terminal} was confirmed${at}${byWhom}. Nothing left to confirm.` }
                : { ok: false, message: `The change on ${terminal} was already kept${at}${byWhom}, so the device won't roll it back. To undo it, propose the reverse change.` }
        case 'rolled-back':
            return keep
                ? { ok: false, message: `The change on ${terminal} was already rolled back${at}${byWhom}, so there is nothing to keep. Propose it again if it's still wanted.` }
                : { ok: true, message: `Already rolled back${at}${byWhom}: the configuration on ${terminal} is as it was before the change.` }
        case 'expired':
            return keep
                ? { ok: false, message: `The change on ${terminal} wasn't confirmed in time, so the device already rolled it back${at}. Propose it again if it's still wanted.` }
                : { ok: true, message: `Already rolled back: the change on ${terminal} wasn't confirmed in time, so the device rolled it back by itself${at}.` }
        case 'cancelled':
            return keep
                ? { ok: false, message: `The change on ${terminal} was cancelled before it was committed, so there is nothing to keep.` }
                : { ok: true, message: `Nothing to roll back: the change on ${terminal} was cancelled before it was committed.` }
        case 'no-change':
            return keep
                ? { ok: false, message: `The change on ${terminal} changed nothing on the device, so there is nothing to keep.` }
                : { ok: true, message: `Nothing to roll back: the change on ${terminal} changed nothing on the device.` }
        case 'failed':
            return { ok: false, message: `The change on ${terminal} wasn't committed${change.note ? ` (${change.note.replace(/\.$/, '')})` : ''}, so there is nothing to ${keep ? 'keep' : 'roll back'}.` }
        case 'unprotected':
            return { ok: false, message: `The change on ${terminal} was applied without an automatic rollback, so there is nothing to ${keep ? 'confirm' : 'roll back automatically'}.${keep ? '' : ' To undo it, propose the reverse change.'}` }
        case 'checking':
        case 'awaiting-approval':
        case 'committing':
            return { ok: false, message: `The change on ${terminal} isn't committed yet: it's ${change.status === 'committing' ? 'being committed' : 'waiting for the user\'s approval'}.` }
        default:
            return null
    }
}
