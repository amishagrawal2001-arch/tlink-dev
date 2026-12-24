import stripAnsi from 'strip-ansi'
import { SerialPortStream } from '@serialport/stream'
import { LogService, NotificationsService } from 'tlink-core'
import { NetworkPlatformService } from 'tlink-ssh'
import { Subject, Observable } from 'rxjs'
import { Injector, NgZone } from '@angular/core'
import { BaseSession, ConnectableTerminalProfile, InputProcessingOptions, InputProcessor, LoginScriptsOptions, StreamProcessingOptions, TerminalStreamProcessor, UTF8SplitterMiddleware } from 'tlink-terminal'
import { SerialService } from './services/serial.service'
import { SlowFeed } from './slowFeed'

export interface SerialProfile extends ConnectableTerminalProfile {
    options: SerialProfileOptions
}

export interface SerialProfileOptions extends StreamProcessingOptions, LoginScriptsOptions {
    port: string
    baudrate?: number
    databits?: number
    stopbits?: number
    parity?: string
    rtscts?: boolean
    xon?: boolean
    xoff?: boolean
    xany?: boolean
    slowSend?: boolean
    input: InputProcessingOptions,
}

export const BAUD_RATES = [
    110, 150, 300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600, 1500000,
]

export interface SerialPortInfo {
    name: string
    description?: string
}

export class SerialSession extends BaseSession {
    serial: SerialPortStream|null

    get serviceMessage$ (): Observable<string> { return this.serviceMessage }
    private serviceMessage = new Subject<string>()
    private streamProcessor: TerminalStreamProcessor
    private slowFeed: SlowFeed|null = null
    private zone: NgZone
    private notifications: NotificationsService
    private serialService: SerialService
    private platformService: NetworkPlatformService | null = null
    /** Stable id used by NetworkPlatformService — same shape SSH/Telnet
     *  use, so all three transports key into the shared service map
     *  consistently. Console-port serial connections to network gear
     *  benefit from the same vendor-aware snippet picker. */
    readonly platformSessionId: string

    constructor (injector: Injector, public profile: SerialProfile) {
        super(injector.get(LogService).create(`serial-${profile.options.port}`))
        this.serialService = injector.get(SerialService)

        this.zone = injector.get(NgZone)
        this.notifications = injector.get(NotificationsService)
        this.platformSessionId = `serial:${profile.options.port}:${Date.now()}`
        try {
            this.platformService = injector.get(NetworkPlatformService)
        } catch {
            // SSH module may not be loaded — graceful no-op detection.
            this.platformService = null
        }

        this.streamProcessor = new TerminalStreamProcessor(profile.options)
        this.middleware.push(this.streamProcessor)

        if (this.profile.options.slowSend) {
            this.slowFeed = new SlowFeed(
                byte => this.serial?.write(byte),
                () => parseInt(this.profile.options.baudrate as any),
            )
        }

        this.middleware.push(new UTF8SplitterMiddleware())
        this.middleware.push(new InputProcessor(profile.options.input))

        this.setLoginScriptsOptions(profile.options)
    }

    async start (): Promise<void> {
        if (!this.profile.options.port) {
            this.profile.options.port = (await this.serialService.listPorts())[0].name
        }

        const serial = this.serial = new SerialPortStream({
            binding: this.serialService.detectBinding(),
            path: this.profile.options.port,
            autoOpen: false,
            baudRate: parseInt(this.profile.options.baudrate as any),
            dataBits: this.profile.options.databits ?? 8 as any,
            stopBits: this.profile.options.stopbits ?? 1 as any,
            parity: this.profile.options.parity ?? 'none',
            rtscts: this.profile.options.rtscts ?? false,
            xon: this.profile.options.xon ?? false,
            xoff: this.profile.options.xoff ?? false,
            xany: this.profile.options.xany ?? false,
        })
        let connected = false
        await new Promise(async (resolve, reject) => {
            serial.on('open', () => {
                connected = true
                this.zone.run(resolve)
            })
            serial.on('error', error => {
                this.zone.run(() => {
                    if (connected) {
                        this.notifications.error(error.message)
                    } else {
                        reject(error)
                    }
                    this.destroy()
                })
            })
            serial.on('close', () => {
                this.emitServiceMessage('Port closed')
                this.destroy()
            })

            try {
                serial.open()
            } catch (e) {
                this.notifications.error((e as Error).message)
                reject(e instanceof Error ? e : new Error(String(e)))
            }
        })

        this.open = true
        setTimeout(() => this.streamProcessor.start())

        serial.on('readable', () => {
            this.emitOutput(serial.read())
        })

        serial.on('end', () => {
            this.logger.info('Shell session ended')
            if (this.open) {
                this.destroy()
            }
        })

        // Network-vendor detection — feed the post-open output stream
        // into the shared platform service. Self-bounds via buffer +
        // timeout caps so a long-running serial console that never
        // matches doesn't keep scanning forever.
        this.platformService?.attach(this.platformSessionId, this.output$)

        this.loginScriptProcessor?.executeUnconditionalScripts()
    }

    write (data: Buffer): void {
        const { slowFeed } = this
        if (slowFeed) {
            this.zone.runOutsideAngular(() => slowFeed.push(data))
        } else {
            this.serial?.write(data)
        }
    }

    async destroy (): Promise<void> {
        this.slowFeed?.stop()
        this.serviceMessage.complete()
        // Free the platform-detection bookkeeping for this session.
        this.platformService?.forget(this.platformSessionId)
        await super.destroy()
    }

    // eslint-disable-next-line @typescript-eslint/no-empty-function, @typescript-eslint/explicit-module-boundary-types, @typescript-eslint/no-empty-function
    resize (_, __) {
        this.streamProcessor.resize()
    }

    kill (_?: string): void {
        this.serial?.close()
    }

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    async getChildProcesses (): Promise<any[]> {
        return []
    }

    async gracefullyKillProcess (): Promise<void> {
        this.kill('TERM')
    }

    supportsWorkingDirectory (): boolean {
        return false
    }

    async getWorkingDirectory (): Promise<string|null> {
        return null
    }
}
