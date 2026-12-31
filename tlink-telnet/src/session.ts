/* eslint-disable @typescript-eslint/no-unsafe-enum-comparison */
import { Socket } from 'net'
import colors from 'ansi-colors'
import stripAnsi from 'strip-ansi'
import { Injector } from '@angular/core'
import { LogService } from 'tlink-core'
import { BaseSession, ConnectableTerminalProfile, InputProcessingOptions, InputProcessor, LoginScriptsOptions, StreamProcessingOptions, TerminalStreamProcessor, UTF8SplitterMiddleware } from 'tlink-terminal'
import { NetworkPlatformService } from 'tlink-ssh'
import { Subject, Observable } from 'rxjs'
import { escapeCommands, findTelnetStart, TelnetCommands, TelnetParser } from './telnetParser'


export interface TelnetProfile extends ConnectableTerminalProfile {
    options: TelnetProfileOptions
}

export interface TelnetProfileOptions extends StreamProcessingOptions, LoginScriptsOptions {
    host: string
    port?: number
    input: InputProcessingOptions,
}

enum TelnetOptions {
    ECHO = 0x1,
    AUTH_OPTIONS = 0x25,
    SUPPRESS_GO_AHEAD = 0x03,
    TERMINAL_TYPE = 0x18,
    NEGO_WINDOW_SIZE = 0x1f,
    NEGO_TERMINAL_SPEED = 0x20,
    STATUS = 0x05,
    REMOTE_FLOW_CONTROL = 0x21,
    X_DISPLAY_LOCATION = 0x23,
    NEW_ENVIRON = 0x27,
}

export class TelnetSession extends BaseSession {
    get serviceMessage$ (): Observable<string> { return this.serviceMessage }

    private serviceMessage = new Subject<string>()
    private socket: Socket
    private streamProcessor: TerminalStreamProcessor
    private telnetProtocol = false
    /** Not telnet but plain text or data: nothing in it is a command. */
    private rawSocket = false
    /** An IAC at the end of a packet, until the next one shows whether telnet starts there. */
    private heldByte: Buffer = Buffer.alloc(0)
    private telnetParser = new TelnetParser({
        onOption: (command, option) => this.onTelnetOption(command, option),
        onSuboption: (option, value) => this.onTelnetSuboption(option, value),
    })

    private lastWidth = 0
    private lastHeight = 0
    /** Our requests that the server hasn't answered yet, as `command option`. */
    private requestedOptions = new Set<string>()
    private telnetRemoteEcho = false
    private platformService: NetworkPlatformService | null = null
    /** Stable id used by NetworkPlatformService to key the detected
     *  platform per session. Same shape as the SSH plugin's so both
     *  transports key consistently into the shared service map. */
    readonly platformSessionId: string

    constructor (
        injector: Injector,
        public profile: TelnetProfile,
    ) {
        super(injector.get(LogService).create(`telnet-${profile.options.host}-${profile.options.port}`))
        this.streamProcessor = new TerminalStreamProcessor(profile.options)
        this.middleware.push(this.streamProcessor)
        this.middleware.push(new UTF8SplitterMiddleware())
        this.middleware.push(new InputProcessor(profile.options.input))
        this.setLoginScriptsOptions(profile.options)
        this.platformSessionId = `telnet:${profile.options.host}:${profile.options.port ?? 23}:${Date.now()}`
        try {
            this.platformService = injector.get(NetworkPlatformService)
        } catch {
            // DI lookup can fail in test fixtures or when the SSH module
            // isn't loaded — graceful no-op detection in that case.
            this.platformService = null
        }
    }

    async start (): Promise<void> {
        this.socket = new Socket()
        this.emitServiceMessage(`Connecting to ${this.profile.options.host}`)

        return new Promise((resolve, reject) => {
            this.socket.on('error', err => {
                this.emitServiceMessage(colors.bgRed.black(' X ') + ` Socket error: ${err as any}`)
                reject(err)
                this.destroy()
            })
            this.socket.on('close', () => {
                this.emitServiceMessage('Connection closed')
                // Only counts while connecting (Disconnect in the middle of it)
                reject(new Error('Connection closed'))
                this.destroy()
            })
            this.socket.on('data', data => this.onData(data))
            this.socket.connect(this.profile.options.port ?? 23, this.profile.options.host, () => {
                this.emitServiceMessage('Connected')
                this.open = true
                setTimeout(() => this.streamProcessor.start())
                this.loginScriptProcessor?.executeUnconditionalScripts()
                // Network-vendor detection — feed early session output
                // into NetworkPlatformService. Service self-bounds: stops
                // scanning once it matches OR after the buffer/timeout
                // caps. Reuses the SSH-side regex catalog + snippet packs.
                this.platformService?.attach(this.platformSessionId, this.output$)
                resolve()
            })
        })
    }

    requestOption (cmd: TelnetCommands, option: TelnetOptions): void {
        this.requestedOptions.add(`${cmd} ${option}`)
        this.emitTelnet(cmd, option)
    }

    emitServiceMessage (msg: string): void {
        this.serviceMessage.next(msg)
        this.logger.info(stripAnsi(msg))
    }

    onData (data: Buffer): void {
        if (this.telnetProtocol) {
            this.emitOutput(this.telnetParser.parse(data))
            return
        }
        if (this.rawSocket) {
            this.emitOutput(data)
            return
        }

        data = Buffer.concat([this.heldByte, data])
        this.heldByte = Buffer.alloc(0)
        const { start, isRaw, unsure } = findTelnetStart(data)
        if (start !== null) {
            this.telnetProtocol = true
            this.requestOption(TelnetCommands.DO, TelnetOptions.SUPPRESS_GO_AHEAD)
            this.emitTelnet(TelnetCommands.WILL, TelnetOptions.TERMINAL_TYPE)
            this.emitTelnet(TelnetCommands.WILL, TelnetOptions.NEGO_WINDOW_SIZE)
            data = Buffer.concat([data.subarray(0, start), this.telnetParser.parse(data.subarray(start))])
        } else if (unsure) {
            this.heldByte = data.subarray(-1)
            data = data.subarray(0, -1)
        }
        this.rawSocket = isRaw
        this.emitOutput(data)
    }

    emitTelnet (command: TelnetCommands, option: TelnetOptions): void {
        this.logger.debug('>', TelnetCommands[command], TelnetOptions[option] || option)
        this.socket.write(Buffer.from([TelnetCommands.IAC, command, option]))
    }

    emitTelnetSuboption (option: TelnetOptions, value: Buffer): void {
        this.logger.debug('>', 'SUBOPTION', TelnetOptions[option], value)
        this.socket.write(Buffer.from([
            TelnetCommands.IAC,
            TelnetCommands.SUBOPTION,
            option,
            ...escapeCommands(value),
            TelnetCommands.IAC,
            TelnetCommands.SUBOPTION_END,
        ]))
    }

    private onTelnetOption (command: TelnetCommands, option: TelnetOptions): void {
        this.logger.debug('<', TelnetCommands[command], TelnetOptions[option] || option)

        if (option === TelnetOptions.ECHO && (command === TelnetCommands.WILL || command === TelnetCommands.WONT)) {
            this.telnetRemoteEcho = command === TelnetCommands.WILL
            this.streamProcessor.setRemoteEcho(this.telnetRemoteEcho)
        }

        // An answer to a request of ours needs no answer
        const isWillOrWont = command === TelnetCommands.WILL || command === TelnetCommands.WONT
        const requests = isWillOrWont ? [TelnetCommands.DO, TelnetCommands.DONT] : [TelnetCommands.WILL, TelnetCommands.WONT]
        if (requests.filter(request => this.requestedOptions.delete(`${request} ${option}`)).length) {
            return
        }

        if (command === TelnetCommands.WILL) {
            if ([
                TelnetOptions.SUPPRESS_GO_AHEAD,
                TelnetOptions.ECHO,
            ].includes(option)) {
                this.emitTelnet(TelnetCommands.DO, option)
                if (option === TelnetOptions.ECHO && this.streamProcessor.forceEcho) {
                    this.streamProcessor.forceEcho = false
                    this.requestOption(TelnetCommands.WONT, option)
                }
            } else {
                this.logger.debug('(!) Unhandled option')
                this.emitTelnet(TelnetCommands.DONT, option)
            }
        }
        if (command === TelnetCommands.DO) {
            if (option === TelnetOptions.NEGO_WINDOW_SIZE) {
                this.emitTelnet(TelnetCommands.WILL, option)
                this.emitSize()
            } else if (option === TelnetOptions.ECHO) {
                if (this.telnetRemoteEcho) {
                    this.streamProcessor.forceEcho = false
                    this.emitTelnet(TelnetCommands.WONT, option)
                } else {
                    this.streamProcessor.forceEcho = true
                    this.emitTelnet(TelnetCommands.WILL, option)
                }
            } else if (option === TelnetOptions.TERMINAL_TYPE) {
                this.emitTelnet(TelnetCommands.WILL, option)
            } else {
                this.logger.debug('(!) Unhandled option')
                this.emitTelnet(TelnetCommands.WONT, option)
            }
        }
        if (command === TelnetCommands.DONT) {
            if (option === TelnetOptions.ECHO) {
                this.streamProcessor.forceEcho = false
            } else {
                this.logger.debug('(!) Unhandled option')
            }
            this.emitTelnet(TelnetCommands.WONT, option)
        }
        if (command === TelnetCommands.WONT) {
            if (option !== TelnetOptions.ECHO) {
                this.logger.debug('(!) Unhandled option')
            }
            this.emitTelnet(TelnetCommands.DONT, option)
        }
    }

    private onTelnetSuboption (option: TelnetOptions, value: Buffer): void {
        this.logger.debug('<', 'SUBOPTION', TelnetOptions[option] || option, value)

        if (option === TelnetOptions.TERMINAL_TYPE && value[0] === TelnetCommands.SUBOPTION_SEND) {
            this.emitTelnetSuboption(option, Buffer.from([0, ...Buffer.from('XTERM-256COLOR')]))
        }
    }

    // eslint-disable-next-line @typescript-eslint/no-empty-function
    resize (w: number, h: number): void {
        if (w && h) {
            this.lastWidth = w
            this.lastHeight = h
        }
        if (this.lastWidth && this.lastHeight && this.telnetProtocol) {
            this.emitSize()
        }
    }

    private emitSize () {
        if (this.lastWidth && this.lastHeight) {
            this.emitTelnetSuboption(TelnetOptions.NEGO_WINDOW_SIZE, Buffer.from([
                this.lastWidth >> 8, this.lastWidth & 0xff,
                this.lastHeight >> 8, this.lastHeight & 0xff,
            ]))
        } else {
            this.emitTelnet(TelnetCommands.WONT, TelnetOptions.NEGO_WINDOW_SIZE)
        }
    }

    write (data: Buffer): void {
        this.socket.write(this.telnetProtocol ? escapeCommands(data) : data)
    }

    kill (_signal?: string): void {
        this.socket.destroy()
    }

    async destroy (): Promise<void> {
        if (this.heldByte.length) {
            this.emitOutput(this.heldByte)
            this.heldByte = Buffer.alloc(0)
        }
        this.streamProcessor.close()
        this.serviceMessage.complete()
        this.kill()
        // Free the platform-detection bookkeeping for this session.
        this.platformService?.forget(this.platformSessionId)
        await super.destroy()
    }

    async getChildProcesses (): Promise<any[]> {
        return []
    }

    async gracefullyKillProcess (): Promise<void> {
        this.kill()
    }

    supportsWorkingDirectory (): boolean {
        return false
    }

    async getWorkingDirectory (): Promise<string|null> {
        return null
    }
}
