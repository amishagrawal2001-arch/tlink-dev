import colors from 'ansi-colors'
import * as ZModem from 'zmodem.js'
import { Observable, filter } from 'rxjs'
import { Injectable } from '@angular/core'
import { TerminalDecorator } from '../api/decorator'
import { BaseTerminalTabComponent } from '../api/baseTerminalTab.component'
import { SessionMiddleware } from '../api/middleware'
import { WriteQueue } from './writeQueue'
import { LogService, Logger, HotkeysService, PlatformService, FileDownload, FileUpload } from 'tlink-core'

const SPACER = '            '

class ZModemMiddleware extends SessionMiddleware {
    private sentry: ZModem.Sentry
    private isActive = false
    private logger: Logger
    private activeSession: any = null
    private cancelEvent: Observable<any>

    constructor (
        log: LogService,
        hotkeys: HotkeysService,
        private platform: PlatformService,
    ) {
        super()
        this.cancelEvent = this.outputToSession$.pipe(filter(x => x.length === 1 && x[0] === 3))

        this.logger = log.create('zmodem')
        this.sentry = new ZModem.Sentry({
            to_terminal: data => {
                if (this.isActive && this.activeSession) {
                    this.outputToTerminal.next(Buffer.from(data))
                }
            },
            sender: data => this.outputToSession.next(Buffer.from(data)),
            on_detect: async detection => {
                try {
                    this.isActive = true
                    await this.process(detection)
                } finally {
                    // Another one can have started while the last file of this one was being written
                    if (!this.activeSession) {
                        this.isActive = false
                    }
                }
            },
            on_retract: () => {
                this.showMessage('transfer cancelled')
                this.activeSession = null
                this.isActive = false
            },
        })
    }

    feedFromSession (data: Buffer): void {
        if (this.isActive || this.activeSession) {
            try {
                this.sentry.consume(data)
            } catch (e) {
                this.showMessage(colors.bgRed.black(' Error ') + ' ' + e)
                this.logger.error('protocol error', e)
                this.activeSession?.abort()
                this.activeSession = null
                this.isActive = false
                // Don't forward the problematic data to terminal
                return
            }
        } else {
            try {
                this.sentry.consume(data)
            } catch (e) {
                this.logger.error('zmodem detection error', e)
            }

            this.outputToTerminal.next(data)
        }
    }

    private async process (detection): Promise<void> {
        this.showMessage(colors.bgBlue.black(' ZMODEM ') + ' Session started')
        this.showMessage('------------------------')

        const zsession = detection.confirm()
        this.activeSession = zsession
        this.logger.info('new session', zsession)

        try {
            if (zsession.type === 'send') {
                const transfers = await this.platform.startUpload({ multiple: true })
                let filesRemaining = transfers.length
                let sizeRemaining = transfers.reduce((a, b) => a + b.getSize(), 0)
                for (const transfer of transfers) {
                    await this.sendFile(zsession, transfer, { files: filesRemaining, bytes: sizeRemaining })
                    filesRemaining--
                    sizeRemaining -= transfer.getSize()
                }
                await zsession.close()
            } else {
                const sessionEnd = new Promise<void>(resolve => zsession.on('session_end', () => resolve()))
                const files: Promise<void>[] = []
                zsession.on('offer', xfer => {
                    files.push(this.receiveFile(xfer, zsession, sessionEnd))
                })

                zsession.start()

                await sessionEnd
                // The terminal goes on while the last file is still being written
                this.releaseTerminal(zsession)
                await Promise.all(files)
                if (zsession.aborted()) {
                    return
                }
            }

            this.showMessage(colors.bgBlue.black(' ZMODEM ') + ' Complete')
        } catch (error) {
            this.logger.error('ZMODEM session error', error)
            this.showMessage(colors.bgRed.black(' ZMODEM ') + ` Session failed: ${error.message}`)
            try {
                zsession.abort()
            } catch { }
        } finally {
            this.releaseTerminal(zsession)
        }
    }

    private releaseTerminal (zsession) {
        if (this.activeSession === zsession) {
            this.activeSession = null
            this.isActive = false
        }
    }

    private async receiveFile (xfer, zsession, sessionEnd: Promise<void>) {
        const details: {
            name: string,
            size: number,
        } = xfer.get_details()
        this.showMessage(colors.bgYellow.black(' Offered ') + ' ' + details.name, true)
        this.logger.info('offered', xfer)

        let transfer: FileDownload|null = null
        try {
            transfer = await this.platform.startDownload(details.name, 0o644, details.size)
        } catch (error) {
            this.showFileError(details.name, error)
        }
        if (!transfer) {
            this.showMessage(colors.bgRed.black(' Rejected ') + ' ' + details.name)
            try {
                xfer.skip()
            } catch { } // The other side is gone
            return
        }

        let canceled = false
        let receiving = true
        let interrupt: (reason: Error) => void = () => null
        const interrupted = new Promise<never>((_resolve, reject) => {
            interrupt = reject
        })
        const stop = (reason: Error) => {
            interrupt(reason)
            // Once all of the file is in, this would skip the next one
            if (receiving) {
                receiving = false
                try {
                    zsession._skip()
                } catch { }
            }
        }
        const cancel = () => {
            canceled = true
            stop(new Error('Canceled'))
        }
        const cancelSubscription = this.cancelEvent.subscribe({
            next: cancel,
            complete: () => stop(new Error('The connection was closed')),
        })
        const file = transfer
        const queue = new WriteQueue(chunk => file.write(chunk), stop)

        try {
            await Promise.race([
                xfer.accept({
                    on_input: chunk => {
                        if (!receiving) {
                            return
                        }
                        if (file.isCancelled()) { // In the list of transfers
                            cancel()
                            return
                        }
                        queue.push(Buffer.from(chunk))
                        this.showMessage(colors.bgYellow.black(' ' + Math.round(100 * file.getCompletedBytes() / details.size).toString().padStart(3, ' ') + '% ') + ' ' + details.name, true)
                    },
                }),
                interrupted,
                sessionEnd.then(() => {
                    throw new Error('The transfer ended before the file did')
                }),
            ])
            receiving = false

            await Promise.race([queue.finish(), interrupted])
            if (file.isCancelled()) {
                throw new Error('Canceled')
            }
            file.close()
            await file.saved()
            this.showMessage(colors.bgGreen.black(' Received ') + ' ' + details.name)
        } catch (error) {
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- set by the callbacks above
            if (canceled || file.isCancelled()) {
                this.showMessage(colors.bgRed.black(' Canceled ') + ' ' + details.name)
            } else {
                this.showFileError(details.name, error)
            }
            file.cancel()
        } finally {
            cancelSubscription.unsubscribe()
        }
    }

    private showFileError (name: string, error: any) {
        this.logger.error('could not receive the file', error)
        this.showMessage(colors.bgRed.black(' Error ') + ` ${name}: ${error?.message ?? error}`)
    }

    private async sendFile (zsession, transfer: FileUpload, remaining: { files: number, bytes: number }) {
        const offer = {
            name: transfer.getName(),
            size: transfer.getSize(),
            mode: transfer.getMode(),
            files_remaining: remaining.files,
            bytes_remaining: remaining.bytes,
        }
        this.logger.info('offering', offer)
        this.showMessage(colors.bgYellow.black(' Offered ') + ' ' + offer.name, true)

        const xfer = await zsession.send_offer(offer)
        if (xfer) {
            let canceled = false
            const cancelSubscription = this.cancelEvent.subscribe(() => {
                canceled = true
            })

            while (true) {
                const chunk = await transfer.read()
                // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                if (canceled || !chunk.length) {
                    break
                }

                await xfer.send(chunk)
                this.showMessage(colors.bgYellow.black(' ' + Math.round(100 * transfer.getCompletedBytes() / offer.size).toString().padStart(3, ' ') + '% ') + offer.name, true)
            }

            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (canceled) {
                transfer.cancel()
            } else {
                transfer.close()
            }

            await xfer.end()

            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (canceled) {
                this.showMessage(colors.bgRed.black(' Canceled ') + ' ' + offer.name)
            } else {
                this.showMessage(colors.bgGreen.black(' Sent ') + ' ' + offer.name)
            }

            cancelSubscription.unsubscribe()
        } else {
            transfer.cancel()
            this.showMessage(colors.bgRed.black(' Rejected ') + ' ' + offer.name)
            this.logger.warn('rejected by the other side')
        }
    }

    private showMessage (msg: string, overwrite = false) {
        this.outputToTerminal.next(Buffer.from(`\r${msg}${SPACER}`))
        if (!overwrite) {
            this.outputToTerminal.next(Buffer.from('\r\n'))
        }
    }
}

/** @hidden */
@Injectable()
export class ZModemDecorator extends TerminalDecorator {
    constructor (
        private log: LogService,
        private hotkeys: HotkeysService,
        private platform: PlatformService,
    ) {
        super()
    }

    attach (terminal: BaseTerminalTabComponent<any>): void {
        setTimeout(() => {
            this.attachToSession(terminal)
            this.subscribeUntilDetached(terminal, terminal.sessionChanged$.subscribe(() => {
                this.attachToSession(terminal)
            }))
        })
    }

    private attachToSession (terminal: BaseTerminalTabComponent<any>) {
        if (!terminal.session) {
            return
        }
        terminal.session.middleware.unshift(new ZModemMiddleware(this.log, this.hotkeys, this.platform))
    }
}
