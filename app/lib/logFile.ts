import { app, ipcMain } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import { format } from 'util'

const MAX_SIZE = 5 * 1024 * 1024
/** Older files kept: nexterm.log.1 … nexterm.log.3. */
const KEEP = 3
/** Longer messages are cut (a dumped buffer shouldn't fill the file). */
const MAX_LINE = 20_000
const LEVELS = new Set(['error', 'warn', 'info'])

/**
 * The app's log, one file under the profile folder that both the main process and
 * the windows write to (the windows through 'app:log'). Rotated at 5 MB.
 */
export class LogFile {
    private queue: string[] = []
    private writing = false
    private size = -1
    // Not a parameter property: the tests load this file with Node's type stripping, which has none
    // eslint-disable-next-line @typescript-eslint/parameter-properties
    private resolvePath: () => string

    constructor (resolvePath: () => string) {
        this.resolvePath = resolvePath
    }

    get filePath (): string {
        return this.resolvePath()
    }

    write (level: string, source: string, text: string): void {
        const body = text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}… (${text.length - MAX_LINE} more characters)` : text
        this.queue.push(`${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${source}] ${body.replace(/\r?\n/g, '\n    ')}\n`)
        void this.flush()
    }

    /** Resolves once everything written so far is in the file. */
    async flushed (): Promise<void> {
        while (this.writing || this.queue.length) {
            await new Promise(resolve => setTimeout(resolve, 5))
        }
    }

    private async flush (): Promise<void> {
        if (this.writing) {
            return
        }
        this.writing = true
        try {
            const file = this.filePath
            while (this.queue.length) {
                const chunk = this.queue.splice(0).join('')
                if (this.size < 0) {
                    await fs.promises.mkdir(path.dirname(file), { recursive: true })
                    this.size = (await fs.promises.stat(file).catch(() => null))?.size ?? 0
                }
                if (this.size > 0 && this.size + chunk.length > MAX_SIZE) {
                    await this.rotate(file)
                }
                await fs.promises.appendFile(file, chunk)
                this.size += Buffer.byteLength(chunk)
            }
        } catch {
            // Logging never stops the app; what couldn't be written is dropped
            this.queue = []
            this.size = -1
        } finally {
            this.writing = false
        }
    }

    private async rotate (file: string): Promise<void> {
        for (let i = KEEP - 1; i >= 1; i--) {
            await fs.promises.rename(`${file}.${i}`, `${file}.${i + 1}`).catch(() => null)
        }
        await fs.promises.rename(file, `${file}.1`).catch(() => null)
        this.size = 0
    }
}

export const appLog = new LogFile(() => path.join(app.getPath('userData'), 'logs', 'nexterm.log'))

/** The main process's console warnings and errors go to the file too; the windows send theirs. */
export function startAppLog (): void {
    appLog.write('info', 'main', `NexTerm ${app.getVersion()} started (${process.platform} ${process.arch}, Electron ${process.versions.electron})`)
    for (const level of ['warn', 'error'] as const) {
        const original = console[level].bind(console)
        console[level] = (...args: unknown[]) => {
            original(...args)
            appLog.write(level, 'main', format(...args))
        }
    }
    ipcMain.on('app:log', (_event, ...args: unknown[]) => {
        const [level, source, text] = args
        if (typeof level === 'string' && LEVELS.has(level) && typeof source === 'string' && typeof text === 'string') {
            appLog.write(level, source.slice(0, 80), text)
        }
    })
    ipcMain.on('app:log-path', event => {
        event.returnValue = appLog.filePath
    })
}
