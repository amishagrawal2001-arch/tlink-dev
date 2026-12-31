import * as russh from 'russh'
import { Injectable } from '@angular/core'
import { merge, Observable, take } from 'rxjs'
import { TranslateService } from 'tlink-core'
import { SSHProfile } from '../api'
import { QuietLoginService } from './quietLogin.service'

/** A connection to a port behind an SSH server: bytes in, bytes out. */
export interface Tunnel {
    data$: Observable<Uint8Array>
    /** Once, when either side or the SSH connection ends. */
    closed$: Observable<void>
    write: (data: Uint8Array) => void
    close: () => Promise<void>
}

/** Connections through a saved SSH profile for other parts of the app, without a tab. */
@Injectable({ providedIn: 'root' })
export class TunnelService {
    constructor (
        private logins: QuietLoginService,
        private translate: TranslateService,
    ) { }

    /** Logs in as QuietLoginService does, then connects from that server to `host`:`port`. */
    async open (profile: SSHProfile, host: string, port: number): Promise<Tunnel> {
        const session = await this.logins.login(profile)
        try {
            if (!(session.ssh instanceof russh.AuthenticatedSSHClient)) {
                throw new Error(this.translate.instant('Could not log in with the SSH profile "{name}".', { name: profile.name }))
            }
            const channel = await session.ssh.activateChannel(await session.ssh.openTCPForwardChannel({
                addressToConnectTo: host,
                portToConnectTo: port,
                originatorAddress: '127.0.0.1',
                originatorPort: 0,
            }).catch(error => {
                const forbidden = /prohibited/i.test(String(error))
                throw new Error(this.translate.instant(forbidden
                    ? 'Logged in to "{name}", but that server doesn\'t allow connections through it.'
                    : 'Logged in to "{name}", but that server can\'t connect to {host}:{port}.', { name: profile.name, host, port }))
            }))
            return {
                data$: channel.data$,
                closed$: merge(channel.closed$, session.willDestroy$).pipe(take(1)),
                write: data => { channel.write(data).catch(() => undefined) }, // its end is reported by closed$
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
