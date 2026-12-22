import * as nodeFs from 'fs'
import * as nodePath from 'path'

export interface ConversationMeta {
    id: string
    /** Which device the conversation belongs to (see deviceConversationKey). */
    deviceKey: string
    deviceLabel: string
    title: string
    createdAt: number
    updatedAt: number
    messageCount: number
}

/** The synchronous fs calls the store needs (injectable for tests). */
export interface SyncFs {
    existsSync: (path: string) => boolean
    readFileSync: (path: string, encoding: 'utf8') => string
    writeFileSync: (path: string, data: string, options: { encoding: 'utf8', mode: number }) => void
    renameSync: (from: string, to: string) => void
    mkdirSync: (path: string, options: { recursive: boolean, mode?: number }) => unknown
    chmodSync: (path: string, mode: number) => void
    rmdirSync: (path: string) => void
    unlinkSync: (path: string) => void
}

// Conversations hold terminal output and commands: readable by this user only.
const FILE_MODE = 0o600
const DIR_MODE = 0o700

/** What a window last read or wrote of a conversation. */
export interface ConversationSnapshot {
    /** The index's updatedAt then: a different one means another window has saved since. */
    updatedAt: number
    messageIds: string[]
}

export interface StoredConversation {
    meta: ConversationMeta
    messages: unknown[]
}

export interface SavedConversation extends StoredConversation {
    /** Another window had saved since `base`; `messages` holds both windows' changes. */
    merged: boolean
}

/** A stored message's id, if it has one. */
export function storedMessageId (message: unknown): string | undefined {
    const id = (message as { id?: unknown } | null)?.id
    return typeof id === 'string' && id ? id : undefined
}

/** The ids of stored messages, for a ConversationSnapshot. */
export function messageIds (messages: readonly unknown[]): string[] {
    return messages.map(storedMessageId).filter((id): id is string => !!id)
}

/**
 * A conversation saved from two windows: `base` is what this window last
 * read or wrote, `theirs` what another window has saved since, `ours` what
 * this window has now. Keeps both windows' new messages, keeps out what
 * either window removed (Clear, Regenerate, Retry), and takes this window's
 * copy of a message both have (the same object).
 *
 * The other window's messages stay where they are. This window's new
 * question goes last; a reply (or error) goes right after the message
 * before it here, so it stays with its question even when the other window
 * added a turn in between.
 */
export function mergeConversationMessages (baseIds: readonly string[], ours: readonly unknown[], theirs: readonly unknown[]): unknown[] {
    const base = new Set(baseIds)
    const oursById = new Map<string, unknown>()
    for (const message of ours) {
        const id = storedMessageId(message)
        if (id) {
            oursById.set(id, message)
        }
    }
    const result = theirs
        .filter(message => {
            const id = storedMessageId(message)
            return !id || !base.has(id) || oursById.has(id)
        })
        .map(message => oursById.get(storedMessageId(message) ?? '') ?? message)
    const placed = new Set(result)
    // The last of this window's messages placed so far.
    let previous: unknown = null
    for (const message of ours) {
        if (placed.has(message)) {
            previous = message
            continue
        }
        const id = storedMessageId(message)
        if (id && base.has(id)) {
            // The other window removed it.
            continue
        }
        const isQuestion = (message as { role?: unknown } | null)?.role === 'user'
        const after = !isQuestion && previous !== null ? result.indexOf(previous) : -1
        if (after >= 0) {
            result.splice(after + 1, 0, message)
        } else {
            result.push(message)
        }
        placed.add(message)
        previous = message
    }
    return result
}

export const GENERAL_DEVICE_KEY = 'general'

/**
 * Conversation key for a terminal: its SSH host when it has one, otherwise
 * its profile, otherwise "General" (no terminal selected).
 */
export function deviceConversationKey (terminal?: { host?: string | null, profileId?: string | null, title?: string | null } | null): { key: string, label: string } {
    const host = terminal?.host?.trim()
    if (host) {
        return { key: `host:${host.toLowerCase()}`, label: host }
    }
    const profileId = terminal?.profileId?.trim()
    if (profileId) {
        const title = terminal?.title?.trim()
        return { key: `profile:${profileId}`, label: title ? title : profileId }
    }
    return { key: GENERAL_DEVICE_KEY, label: 'General' }
}

/**
 * The terminal changed during a reply or Run all; once that finishes, what
 * happens to the open conversation?
 * - The user picked the terminal: show that device's conversation.
 * - The chat picked it (a connect request, the agent selecting a terminal):
 *   keep the conversation on screen rather than hiding the answer just
 *   given. A General conversation moves to the device it connected to.
 */
export function deferredSwitchAction (pickedByUser: boolean, conversationKey: string, deviceKey: string): 'switch' | 'adopt' | 'keep' {
    if (conversationKey === deviceKey) {
        return 'keep'
    }
    if (pickedByUser) {
        return 'switch'
    }
    return conversationKey === GENERAL_DEVICE_KEY && deviceKey !== GENERAL_DEVICE_KEY ? 'adopt' : 'keep'
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

/** Saves take milliseconds; a lock held longer was left by a window that crashed. */
const DEFAULT_LOCK_WAIT_MS = 250

/**
 * Chat history as one JSON file per conversation plus an index, under the
 * app's config directory. Replaces `chatHistoryByProfile` in config.yaml,
 * which rewrote the whole config on every message and let two chat tabs
 * overwrite each other's history.
 *
 * Each window is its own renderer process, and two can show the same
 * conversation. So the index is re-read on each call, saves and reads that
 * span the index and a conversation file hold a lock (a directory, created
 * atomically), and a save given the window's `base` merges in what another
 * window saved since instead of overwriting it.
 */
export class ConversationStore {
    private readonly conversationsDir: string
    private readonly indexPath: string
    private readonly lockPath: string
    private readonly lockWaitMs: number
    private readonly configChangesPath: string
    private readonly keptPlansPath: string

    constructor (private readonly rootDir: string, private readonly fs: SyncFs = nodeFs as unknown as SyncFs, options: { lockWaitMs?: number } = {}) {
        this.conversationsDir = nodePath.join(rootDir, 'conversations')
        this.indexPath = nodePath.join(rootDir, 'index.json')
        this.lockPath = nodePath.join(rootDir, 'index.lock')
        this.lockWaitMs = options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS
        this.configChangesPath = nodePath.join(rootDir, 'config-changes.json')
        this.keptPlansPath = nodePath.join(rootDir, 'kept-underlay.json')
    }

    /** The saved configuration-change cards, as written (parse them with configChangeStore). */
    readConfigChanges (): unknown[] {
        return this.locked(() => this.readJsonArray(this.configChangesPath))
    }

    /** Rewrite the saved configuration-change cards from what the file holds now, under the lock. */
    updateConfigChanges (update: (saved: unknown[]) => unknown[]): void {
        this.locked(() => {
            this.writeAtomic(this.configChangesPath, JSON.stringify(update(this.readJsonArray(this.configChangesPath)), null, 1))
        })
    }

    /** The kept underlay by device, as written (parse it with keptPlanStore). */
    readKeptPlans (): unknown[] {
        return this.locked(() => this.readJsonArray(this.keptPlansPath))
    }

    /** Rewrite the kept underlay from what the file holds now, under the lock. */
    updateKeptPlans (update: (saved: unknown[]) => unknown[]): void {
        this.locked(() => {
            this.writeAtomic(this.keptPlansPath, JSON.stringify(update(this.readJsonArray(this.keptPlansPath)), null, 1))
        })
    }

    private readJsonArray (file: string): unknown[] {
        if (!this.fs.existsSync(file)) {
            return []
        }
        try {
            const parsed: unknown = JSON.parse(this.fs.readFileSync(file, 'utf8'))
            return Array.isArray(parsed) ? parsed : []
        } catch {
            return []
        }
    }

    list (): ConversationMeta[] {
        if (!this.fs.existsSync(this.indexPath)) {
            return []
        }
        try {
            const parsed: unknown = JSON.parse(this.fs.readFileSync(this.indexPath, 'utf8'))
            return Array.isArray(parsed) ? parsed.filter((m): m is ConversationMeta => typeof m?.id === 'string' && SAFE_ID.test(m.id)) : []
        } catch {
            return []
        }
    }

    listForDevice (deviceKey: string): ConversationMeta[] {
        return this.list()
            .filter(meta => meta.deviceKey === deviceKey)
            .sort((a, b) => b.updatedAt - a.updatedAt)
    }

    latestForDevice (deviceKey: string): ConversationMeta | undefined {
        return this.listForDevice(deviceKey)[0]
    }

    /** A new, empty conversation. Not written until the first save. */
    create (id: string, device: { key: string, label: string }, now = Date.now()): ConversationMeta {
        this.assertId(id)
        return { id, deviceKey: device.key, deviceLabel: device.label, title: 'New conversation', createdAt: now, updatedAt: now, messageCount: 0 }
    }

    load (id: string): unknown[] {
        this.assertId(id)
        const file = this.conversationPath(id)
        if (!this.fs.existsSync(file)) {
            return []
        }
        try {
            const parsed: unknown = JSON.parse(this.fs.readFileSync(file, 'utf8'))
            return Array.isArray(parsed) ? parsed : []
        } catch {
            return []
        }
    }

    /** A saved conversation's index entry and messages, read together; undefined if it isn't saved. */
    read (id: string): StoredConversation | undefined {
        this.assertId(id)
        return this.locked(() => {
            const meta = this.list().find(entry => entry.id === id)
            return meta ? { meta, messages: this.load(id) } : undefined
        })
    }

    /**
     * Write a conversation. With `base` (what this window last read or
     * wrote), messages another window saved since are merged in rather than
     * overwritten. `maxMessages` keeps the newest that many.
     */
    save (meta: ConversationMeta, messages: unknown[], options: { base?: ConversationSnapshot, maxMessages?: number } = {}): SavedConversation {
        this.assertId(meta.id)
        return this.locked(() => {
            const { base, maxMessages } = options
            const stored = this.list().find(entry => entry.id === meta.id)
            const changedSince = base && stored && stored.updatedAt !== base.updatedAt ? base : undefined
            const merged = !!changedSince
            let result = changedSince ? mergeConversationMessages(changedSince.messageIds, messages, this.load(meta.id)) : messages
            if (maxMessages !== undefined && result.length > maxMessages) {
                result = result.slice(-maxMessages)
            }
            this.fs.mkdirSync(this.conversationsDir, { recursive: true, mode: DIR_MODE })
            this.writeAtomic(this.conversationPath(meta.id), JSON.stringify(result))
            const saved = { ...meta, messageCount: result.length }
            const index = this.list().filter(entry => entry.id !== meta.id)
            index.push(saved)
            this.writeAtomic(this.indexPath, JSON.stringify(index, null, 1))
            return { meta: saved, messages: result, merged }
        })
    }

    remove (id: string): void {
        this.assertId(id)
        this.locked(() => {
            const file = this.conversationPath(id)
            if (this.fs.existsSync(file)) {
                this.fs.unlinkSync(file)
            }
            this.writeAtomic(this.indexPath, JSON.stringify(this.list().filter(entry => entry.id !== id), null, 1))
        })
    }

    private conversationPath (id: string): string {
        return nodePath.join(this.conversationsDir, `${id}.json`)
    }

    /**
     * Run `fn` holding the store's lock, so another window's save can't land
     * between its read and its write. Synchronous, like the store: the wait
     * is a few milliseconds at most, and a lock older than lockWaitMs is
     * taken over.
     */
    private locked<T> (fn: () => T): T {
        this.fs.mkdirSync(this.rootDir, { recursive: true, mode: DIR_MODE })
        let deadline = Date.now() + this.lockWaitMs
        for (;;) {
            try {
                this.fs.mkdirSync(this.lockPath, { recursive: false })
                break
            } catch (err) {
                if ((err as { code?: string } | null)?.code !== 'EEXIST') {
                    // Can't lock here (e.g. a read-only folder): still read or save.
                    return fn()
                }
                if (Date.now() >= deadline) {
                    this.releaseLock()
                    deadline = Date.now() + this.lockWaitMs
                }
            }
        }
        try {
            return fn()
        } finally {
            this.releaseLock()
        }
    }

    private releaseLock (): void {
        try {
            this.fs.rmdirSync(this.lockPath)
        } catch {
            // Already gone.
        }
    }

    /**
     * Write via a temp file, owner-only. The rename replaces the old file, so
     * one written by an earlier version (0644) is tightened on its next save.
     */
    private writeAtomic (file: string, data: string): void {
        const tmp = `${file}.tmp`
        this.restrict(nodePath.dirname(file), DIR_MODE)
        this.fs.writeFileSync(tmp, data, { encoding: 'utf8', mode: FILE_MODE })
        // `mode` applies only when the file is created: a temp file left by
        // a crash keeps its old mode.
        this.restrict(tmp, FILE_MODE)
        this.fs.renameSync(tmp, file)
    }

    private restrict (path: string, mode: number): void {
        try {
            this.fs.chmodSync(path, mode)
        } catch {
            // A filesystem without POSIX modes: saving matters more.
        }
    }

    private assertId (id: string): void {
        if (!SAFE_ID.test(id)) {
            throw new Error(`Invalid conversation id: ${id}`)
        }
    }
}
