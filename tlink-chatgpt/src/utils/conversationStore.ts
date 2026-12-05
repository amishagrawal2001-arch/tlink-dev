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
    writeFileSync: (path: string, data: string, encoding: 'utf8') => void
    renameSync: (from: string, to: string) => void
    mkdirSync: (path: string, options: { recursive: boolean }) => unknown
    unlinkSync: (path: string) => void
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

/**
 * Chat history as one JSON file per conversation plus an index, under the
 * app's config directory. Replaces `chatHistoryByProfile` in config.yaml,
 * which rewrote the whole config on every message and let two chat tabs
 * overwrite each other's history.
 *
 * Everything is synchronous and the index is re-read on each call: all chat
 * tabs share one renderer thread, so a read-modify-write can't interleave.
 */
export class ConversationStore {
    private readonly conversationsDir: string
    private readonly indexPath: string

    constructor (rootDir: string, private readonly fs: SyncFs = nodeFs as unknown as SyncFs) {
        this.conversationsDir = nodePath.join(rootDir, 'conversations')
        this.indexPath = nodePath.join(rootDir, 'index.json')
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

    save (meta: ConversationMeta, messages: unknown[]): ConversationMeta {
        this.assertId(meta.id)
        this.fs.mkdirSync(this.conversationsDir, { recursive: true })
        this.writeAtomic(this.conversationPath(meta.id), JSON.stringify(messages))
        const saved = { ...meta, messageCount: messages.length }
        const index = this.list().filter(entry => entry.id !== meta.id)
        index.push(saved)
        this.writeAtomic(this.indexPath, JSON.stringify(index, null, 1))
        return saved
    }

    remove (id: string): void {
        this.assertId(id)
        const file = this.conversationPath(id)
        if (this.fs.existsSync(file)) {
            this.fs.unlinkSync(file)
        }
        this.writeAtomic(this.indexPath, JSON.stringify(this.list().filter(entry => entry.id !== id), null, 1))
    }

    private conversationPath (id: string): string {
        return nodePath.join(this.conversationsDir, `${id}.json`)
    }

    private writeAtomic (file: string, data: string): void {
        const tmp = `${file}.tmp`
        this.fs.writeFileSync(tmp, data, 'utf8')
        this.fs.renameSync(tmp, file)
    }

    private assertId (id: string): void {
        if (!SAFE_ID.test(id)) {
            throw new Error(`Invalid conversation id: ${id}`)
        }
    }
}
