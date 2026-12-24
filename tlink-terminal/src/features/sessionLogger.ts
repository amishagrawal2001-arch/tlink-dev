import { Injectable } from '@angular/core'
import { promises as fs } from 'fs'
import { Subscription } from 'rxjs'
import * as path from 'path'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { TerminalDecorator } from '../api/decorator'
import { numberedPath, openNewFile } from './newFile'
import { HostAppService, LogService, Logger, NotificationsService, Platform, PlatformService, Profile, TranslateService } from 'tlink-core'

interface SessionLogState {
    /** Null until it is open, and after an error. */
    file: fs.FileHandle|null
    filePath: string
    closed: boolean
    /** Starts with the opening of the file, so what comes in meanwhile waits for it. */
    writeQueue: Promise<void>
    settingsKey: string
}

const ANSI_SEQUENCE_REGEX = /(?:\x1b\[[0-?]*[ -/]*[@-~])|(?:\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))|(?:\x9b[0-?]*[ -/]*[@-~])/g

@Injectable()
export class SessionLoggerDecorator extends TerminalDecorator {
    private logger: Logger
    private states = new Map<BaseTerminalTabComponent<any>, SessionLogState>()
    /** When the last file of a tab is closed. The next one can be the same file. */
    private lastClose = new WeakMap<BaseTerminalTabComponent<any>, Promise<void>>()
    /** The files being written, whose names have no time in them. */
    private filesInUse = new Set<string>()

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular DI constructor
    constructor (
        log: LogService,
        private hostApp: HostAppService,
        private platform: PlatformService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) {
        super()
        this.logger = log.create('sessionLogger')
    }

    attach (terminal: BaseTerminalTabComponent<any>): void {
        if (this.hostApp.platform === Platform.Web) {
            return
        }

        let output: Subscription|null = null
        const startLogging = (session: BaseTerminalTabComponent<any>['session']) => {
            output?.unsubscribe()
            this.stopLogging(terminal)
            if (!session) {
                return
            }
            const sessionOutput = output = session.binaryOutput$.subscribe(data => {
                this.handleOutput(terminal, data)
            })
            const stop = () => {
                // The tab can have another session by now
                if (!sessionOutput.closed) {
                    sessionOutput.unsubscribe()
                    this.stopLogging(terminal)
                }
            }
            this.subscribeUntilDetached(terminal, sessionOutput)
            this.subscribeUntilDetached(terminal, session.closed$.subscribe(stop))
            this.subscribeUntilDetached(terminal, session.destroyed$.subscribe(stop))
        }

        this.subscribeUntilDetached(terminal, terminal.sessionChanged$.subscribe(session => {
            startLogging(session)
        }))
        startLogging(terminal.session)
    }

    detach (terminal: BaseTerminalTabComponent<any>): void {
        this.stopLogging(terminal)
        super.detach(terminal)
    }

    private startLogging (terminal: BaseTerminalTabComponent<any>, settings: NonNullable<Profile['sessionLog']>): SessionLogState {
        const state: SessionLogState = {
            file: null,
            filePath: '',
            closed: false,
            writeQueue: Promise.resolve(),
            settingsKey: this.getSettingsKey(settings),
        }
        this.states.set(terminal, state)
        state.writeQueue = (this.lastClose.get(terminal) ?? Promise.resolve())
            .then(async () => {
                await this.openLogFile(state, terminal.profile, settings)
                if (this.states.get(terminal) === state) {
                    (terminal as any).sessionLogPath = state.filePath
                }
            })
            .catch(error => {
                state.closed = true
                this.logger.error('Session log setup failed', error)
                this.notifications.error(this.translate.instant('Failed to start session logging'))
            })
        return state
    }

    private async openLogFile (state: SessionLogState, profile: Profile, settings: NonNullable<Profile['sessionLog']>): Promise<void> {
        const filePath = await this.resolveLogPath(profile, settings)
        await fs.mkdir(path.dirname(filePath), { recursive: true })
        if (settings.append) {
            state.file = await fs.open(filePath, 'a')
            state.filePath = filePath
        } else if (/\{(time|timestamp)\}/.test(this.getFilenameTemplate(settings))) {
            // Every session has a file of its own
            Object.assign(state, await openNewFile(filePath))
        } else {
            // One file that is written over, but never while another tab is writing it
            let number = 1
            while (this.filesInUse.has(numberedPath(filePath, number))) {
                number++
            }
            state.filePath = numberedPath(filePath, number)
            this.filesInUse.add(state.filePath)
            try {
                state.file = await fs.open(state.filePath, 'w')
            } catch (error) {
                this.filesInUse.delete(state.filePath)
                throw error
            }
        }
    }

    private async closeLogFile (state: SessionLogState): Promise<void> {
        const { file } = state
        state.file = null
        try {
            await file?.close()
        } finally {
            if (file) {
                this.filesInUse.delete(state.filePath)
            }
        }
    }

    private enqueueWrite (state: SessionLogState, data: Buffer): void {
        if (state.closed) {
            return
        }
        state.writeQueue = state.writeQueue
            .then(async () => {
                await state.file?.write(data)
            })
            .catch(async error => {
                state.closed = true
                this.logger.error('Session log write failed', error)
                this.notifications.error(this.translate.instant('Session logging failed'))
                await this.closeLogFile(state).catch(() => null)
            })
    }

    private stopLogging (terminal: BaseTerminalTabComponent<any>): void {
        const state = this.states.get(terminal)
        if (!state) {
            return
        }
        this.states.delete(terminal)
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete (terminal as any).sessionLogPath
        state.closed = true
        this.lastClose.set(terminal, state.writeQueue
            .then(() => this.closeLogFile(state))
            .catch(error => this.logger.error('Could not close the session log', error)))
    }

    private handleOutput (terminal: BaseTerminalTabComponent<any>, data: Buffer): void {
        const settings = terminal.profile.sessionLog
        if (!settings?.enabled) {
            this.stopLogging(terminal)
            return
        }
        if (!data.length) {
            return
        }

        let state = this.states.get(terminal)
        if (state?.settingsKey !== this.getSettingsKey(settings)) {
            this.stopLogging(terminal)
            state = this.startLogging(terminal, settings)
        }
        this.enqueueWrite(state, this.formatLogData(data))
    }

    private formatLogData (data: Buffer): Buffer {
        if (!data.length) {
            return data
        }
        let text = data.toString('utf8')
        if (text.includes('\x1b') || text.includes('\x9b')) {
            text = text.replace(ANSI_SEQUENCE_REGEX, '')
        }
        if (text.includes('\r')) {
            text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
        }
        return Buffer.from(text, 'utf8')
    }

    private getSettingsKey (settings: NonNullable<Profile['sessionLog']>): string {
        return [
            settings.enabled ? '1' : '0',
            settings.append ? '1' : '0',
            settings.directory ?? '',
            settings.filenameTemplate ?? '',
        ].join('|')
    }

    private async resolveLogPath (profile: Profile, settings: NonNullable<Profile['sessionLog']>): Promise<string> {
        const baseDir = this.getBaseDirectory()
        const directory = this.resolveDirectory(settings.directory, baseDir)
        const filename = this.resolveFilename(profile, this.getFilenameTemplate(settings))
        return path.join(directory, filename)
    }

    private resolveDirectory (directory: string|undefined, baseDir: string): string {
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- an empty one is none
        let resolved = directory?.trim() || path.join(baseDir, 'session-logs')
        resolved = this.expandPathVars(resolved)
        if (!path.isAbsolute(resolved)) {
            resolved = path.join(baseDir, resolved)
        }
        return resolved
    }

    private getFilenameTemplate (settings: NonNullable<Profile['sessionLog']>): string {
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- an empty one is none
        return settings.filenameTemplate?.trim() || '{profile}-{timestamp}.log'
    }

    private resolveFilename (profile: Partial<Profile>, template: string): string {
        const now = new Date()
        const date = `${now.getFullYear()}-${this.pad2(now.getMonth() + 1)}-${this.pad2(now.getDate())}`
        const time = `${this.pad2(now.getHours())}-${this.pad2(now.getMinutes())}-${this.pad2(now.getSeconds())}`
        const timestamp = `${date}_${time}`
        const context: Record<string, string|undefined> = {
            profile: profile.name ?? 'session',
            type: profile.type ?? 'session',
            host: profile.options?.host ?? '',
            user: profile.options?.user ?? '',
            date,
            time,
            timestamp,
        }
        const raw = template
            .replace(/\{(\w+)\}/g, (_match, key) => this.sanitizePathSegment(context[key] ?? ''))
        let filename = this.sanitizeFilename(raw)
        if (!path.extname(filename)) {
            filename += '.log'
        }
        return filename
    }

    private sanitizeFilename (value: string): string {
        const cleaned = value
            .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
            .replace(/[. ]+$/g, '')
            .trim()
        return cleaned || 'session.log'
    }

    private sanitizePathSegment (value: string): string {
        return value.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim()
    }

    private expandPathVars (value: string): string {
        let result = value
        const home = process.env.HOME ?? process.env.USERPROFILE
        if (home && result.startsWith('~')) {
            result = path.join(home, result.slice(1))
        }
        result = result.replace(/\$([A-Z0-9_]+)/gi, (_match, key) => process.env[key] ?? `$${key}`)
        result = result.replace(/%([^%]+)%/g, (_match, key) => process.env[key] ?? `%${key}%`)
        return result
    }

    private getBaseDirectory (): string {
        const configPath = this.platform.getConfigPath()
        if (configPath) {
            return path.dirname(configPath)
        }
        const home = process.env.HOME ?? process.env.USERPROFILE
        if (home) {
            return path.join(home, '.tlink')
        }
        return process.cwd()
    }

    private pad2 (value: number): string {
        return value.toString().padStart(2, '0')
    }
}
