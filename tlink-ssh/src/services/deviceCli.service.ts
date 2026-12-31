import { Injectable } from '@angular/core'
import { StringDecoder } from 'string_decoder'
import { map, Observable } from 'rxjs'
import { SSHProfile } from '../api'
import { QuietLoginService } from './quietLogin.service'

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
    constructor (private logins: QuietLoginService) { }

    /** Logs in as QuietLoginService does. `terminal` is what the device believes it talks to. */
    async open (profile: SSHProfile, terminal = 'vt100'): Promise<DeviceCli> {
        const session = await this.logins.login(profile)
        try {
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
