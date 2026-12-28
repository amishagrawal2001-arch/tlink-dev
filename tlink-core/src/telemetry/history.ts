import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { TelemetryEvent } from './views'

/** A profile whose values can be kept on disk. */
export interface HistoryOwner {
    id: string
    options: { savedHistoryDays?: number }
}

export interface HistorySize {
    totalBytes: number
    fileCount: number
    oldestDate: string | null
}

/** Values wait this long, or until there are this many, before they are written. */
const FLUSH_INTERVAL_MS = 2000
const FLUSH_AT_LINES = 2000
/** What is read back: a busy device fills gigabytes a day, and the views keep 500 values per path. */
const MAX_LOAD_BYTES = 48 * 1024 * 1024
const CHUNK_BYTES = 1024 * 1024

function dataFolder (): string {
    try {
        const load = (window as unknown as { require?: (module: string) => any }).require
        const folder = load?.('@electron/remote').app.getPath('userData')
        if (folder) { return folder }
    } catch { /* not in the app */ }
    return path.join(os.homedir(), '.tlink')
}

function dayOf (ms: number): string {
    return new Date(ms).toISOString().slice(0, 10)
}

/**
 * Keeps the values of a profile on disk for the days it asks for
 * (`savedHistoryDays`, 0 keeps none), in one file per day:
 * `<folder>/<profile id>/2026-12-28.jsonl`, with lines like
 * `{"p":"/system/memory/state/used","t":1798457746322000000,"v":14292531010}`.
 */
export class TelemetryHistory {
    private readonly waiting = new Map<string, { lines: Map<string, string[]>, count: number, timer: ReturnType<typeof setTimeout> | null }>()
    private readonly pruned = new Map<string, string>()

    constructor (private readonly folder: string, private readonly root = dataFolder) { }

    record (owner: HistoryOwner, event: TelemetryEvent): void {
        const { value } = event
        // JSON has no NaN or Infinity.
        const keep = typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' || typeof value === 'boolean'
        if (!this.days(owner) || event.kind !== 'update' || !keep) { return }
        let own = this.waiting.get(owner.id)
        if (!own) {
            own = { lines: new Map(), count: 0, timer: null }
            this.waiting.set(owner.id, own)
        }
        const day = dayOf(event.timestampNs / 1e6)
        const lines = own.lines.get(day) ?? []
        lines.push(JSON.stringify({ p: event.path, t: event.timestampNs, v: value }))
        own.lines.set(day, lines)
        if (++own.count >= FLUSH_AT_LINES) { this.flush(owner) } else { own.timer ??= setTimeout(() => this.flush(owner), FLUSH_INTERVAL_MS) }
    }

    /** Writes what is waiting. */
    flush (owner: HistoryOwner): void {
        const own = this.waiting.get(owner.id)
        if (!own) { return }
        this.forget(owner)
        const folder = this.folderOf(owner)
        try {
            fs.mkdirSync(folder, { recursive: true })
            for (const [day, lines] of own.lines) { fs.appendFileSync(path.join(folder, `${day}.jsonl`), lines.join('\n') + '\n') }
        } catch (err) {
            console.warn(`Could not keep the history in ${folder}:`, err)
        }
        // Once a day, so that a tab left open for weeks doesn't keep everything.
        const today = dayOf(Date.now())
        if (this.pruned.get(owner.id) !== today) {
            this.pruned.set(owner.id, today)
            this.prune(owner)
        }
    }

    /**
     * Gives the kept values, oldest first. Only the newest part of a large
     * history is read, in steps that leave the window usable.
     */
    async load (owner: HistoryOwner, onValue: (path: string, timestampNs: number, value: unknown) => void): Promise<void> {
        if (!this.days(owner)) { return }
        const first = this.firstDay(owner)
        const parts: { file: string, from: number, size: number }[] = []
        let room = MAX_LOAD_BYTES
        for (const name of this.files(owner).filter(n => n.slice(0, 10) >= first).reverse()) {
            if (room <= 0) { break }
            const file = path.join(this.folderOf(owner), name)
            const size = await fs.promises.stat(file).then(s => s.size, () => 0)
            parts.unshift({ file, from: Math.max(0, size - room), size })
            room -= size
        }
        for (const part of parts) { await this.read(part, onValue) }
    }

    private async read (part: { file: string, from: number, size: number }, onValue: (path: string, timestampNs: number, value: unknown) => void): Promise<void> {
        const file = await fs.promises.open(part.file, 'r').catch(() => null)
        if (!file) { return }
        try {
            const buffer = Buffer.alloc(CHUNK_BYTES)
            let rest = Buffer.alloc(0)
            // The first line of a part that starts in the middle is only half there.
            let whole = !part.from
            for (let at = part.from; at < part.size;) {
                const { bytesRead } = await file.read(buffer, 0, CHUNK_BYTES, at)
                if (!bytesRead) { break }
                at += bytesRead
                const data = Buffer.concat([rest, buffer.subarray(0, bytesRead)])
                const end = data.lastIndexOf(10) + 1
                rest = Buffer.from(data.subarray(end))
                for (const line of data.toString('utf8', 0, end).split('\n')) {
                    if (whole) { this.readLine(line, onValue) }
                    whole = true
                }
                await new Promise(resolve => setTimeout(resolve))
            }
        } finally {
            await file.close()
        }
    }

    private readLine (line: string, onValue: (path: string, timestampNs: number, value: unknown) => void): void {
        if (!line) { return }
        try {
            const row = JSON.parse(line)
            if (typeof row?.p === 'string' && typeof row.t === 'number') { onValue(row.p, row.t, row.v) }
        } catch { /* a line cut off by a crash */ }
    }

    sizeOf (owner: HistoryOwner): HistorySize {
        const names = this.files(owner)
        let totalBytes = 0
        for (const name of names) {
            try {
                totalBytes += fs.statSync(path.join(this.folderOf(owner), name)).size
            } catch { /* gone meanwhile */ }
        }
        return { totalBytes, fileCount: names.length, oldestDate: names[0]?.slice(0, 10) ?? null }
    }

    /** Deletes everything kept for a profile. Returns how many files that were. */
    clearAll (owner: HistoryOwner): number {
        this.forget(owner)
        return this.remove(owner, this.files(owner))
    }

    /** Deletes the days that are too old by now. */
    prune (owner: HistoryOwner): void {
        if (!this.days(owner)) { return }
        const first = this.firstDay(owner)
        this.remove(owner, this.files(owner).filter(n => n.slice(0, 10) < first))
    }

    private remove (owner: HistoryOwner, names: string[]): number {
        let removed = 0
        for (const name of names) {
            try {
                fs.unlinkSync(path.join(this.folderOf(owner), name))
                removed++
            } catch { /* gone meanwhile */ }
        }
        return removed
    }

    private forget (owner: HistoryOwner): void {
        const timer = this.waiting.get(owner.id)?.timer
        if (timer) { clearTimeout(timer) }
        this.waiting.delete(owner.id)
    }

    /** Only a saved profile has an id to keep values under. */
    private days (owner: HistoryOwner): number {
        return owner.id ? Math.max(0, Number(owner.options.savedHistoryDays ?? 0)) : 0
    }

    private firstDay (owner: HistoryOwner): string {
        return dayOf(Date.now() - this.days(owner) * 86_400_000)
    }

    /** The files of a profile, the oldest first. */
    private files (owner: HistoryOwner): string[] {
        if (!owner.id) { return [] }
        try {
            return fs.readdirSync(this.folderOf(owner)).filter(n => /^\d{4}-\d\d-\d\d\.jsonl$/.test(n)).sort()
        } catch {
            return []
        }
    }

    private folderOf (owner: HistoryOwner): string {
        return path.join(this.root(), this.folder, owner.id.replace(/[^a-zA-Z0-9._-]/g, '_'))
    }
}
