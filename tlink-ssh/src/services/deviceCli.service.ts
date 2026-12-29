import { Injectable, Injector } from '@angular/core'
import { StringDecoder } from 'string_decoder'
import { map, Observable } from 'rxjs'
import { SyncedCodeService, TranslateService } from 'tlink-core'
import { SSHProfile } from '../api'
import { SSHSession } from '../session/ssh'

/** The command line of a device: text in, text out. */
export interface DeviceCli {
    output$: Observable<string>
    closed$: Observable<void>
    write: (text: string) => void
    close: () => Promise<void>
}

/** A command line for other parts of the app to use, without a tab. */
@Injectable({ providedIn: 'root' })
export class DeviceCliService {
    constructor (
        private injector: Injector,
        private syncedCode: SyncedCodeService,
        private translate: TranslateService,
    ) { }

    /**
     * Logs in with what the profile has saved. Asks only about a host key that
     * isn't known; anything else that would need an answer is an error, and
     * nothing saved changes. `terminal` is what the device believes it talks to.
     */
    async open (profile: SSHProfile, terminal = 'vt100'): Promise<DeviceCli> {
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
            const started = session.start()
            started.catch(() => undefined) // reported through the race below
            await Promise.race([started, needsAnswers])
            // Wide: a command longer than the line would come back broken up.
            const channel = await session.openShellChannel({ x11: false, terminal, columns: 511, rows: 200 })
            const decoder = new StringDecoder('utf8')
            return {
                output$: channel.data$.pipe(map(data => decoder.write(Buffer.from(data)))),
                closed$: session.willDestroy$,
                write: text => { void channel.write(new Uint8Array(Buffer.from(text))) },
                close: async () => {
                    await channel.close().catch(() => null)
                    await session.destroy()
                },
            }
        } catch (error) {
            await session.destroy()
            throw error
        }
    }
}
