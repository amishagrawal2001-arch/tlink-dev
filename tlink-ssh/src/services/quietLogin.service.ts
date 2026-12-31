import { Injectable, Injector } from '@angular/core'
import { SyncedCodeService, TranslateService } from 'tlink-core'
import { SSHProfile } from '../api'
import { SSHSession } from '../session/ssh'

/** SSH logins for other parts of the app, without a tab. */
@Injectable({ providedIn: 'root' })
export class QuietLoginService {
    constructor (
        private injector: Injector,
        private syncedCode: SyncedCodeService,
        private translate: TranslateService,
    ) { }

    /**
     * Logs in with what the profile has saved. Asks only about a host key that
     * isn't known; anything else that would need an answer is an error, and
     * nothing saved changes.
     */
    async login (profile: SSHProfile): Promise<SSHSession> {
        const plain: SSHProfile = JSON.parse(JSON.stringify(profile))
        if (plain.options.jumpHost) {
            throw new Error(this.translate.instant('The SSH profile "{name}" goes through a jump host, which doesn\'t work here yet.', { name: plain.name }))
        }
        if (!await this.syncedCode.confirm(plain, `The SSH profile "${plain.name}"`)) {
            throw new Error(this.translate.instant('Not connected: you chose not to run the settings of this SSH profile that came from config sync.'))
        }
        const session = new SSHSession(this.injector, { ...plain, options: { ...plain.options, forwardedPorts: [], x11: false, agentForward: false } })
        session.testOnly = true
        try {
            const asking = session.keyboardInteractivePrompt$
            const needsAnswers = new Promise<never>((_, reject) => {
                asking.subscribe(() => reject(new Error(this.translate.instant('The device asks for a password or a code, and none is saved in the SSH profile "{name}".', { name: plain.name }))))
            })
            const started = session.start().catch(error => {
                throw new Error(this.translate.instant('Could not log in with the SSH profile "{name}": {error}', { name: plain.name, error: error instanceof Error ? error.message : String(error) }))
            })
            started.catch(() => undefined) // reported through the race below
            await Promise.race([started, needsAnswers])
            return session
        } catch (error) {
            await session.destroy()
            throw error
        }
    }
}
