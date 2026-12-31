import { createServer, Server } from 'net'
import { Subject } from 'rxjs'
import { Frame, Rect } from './pixels'
import { ScreenSource } from './screenCapture'
import { ScreenInput } from './screenInput'
import { LoginAttempts } from './vncAuth'
import { Viewer, ViewerHost, ViewerInput } from './viewer'

export interface ServerOptions {
    port: number
    /** Whether other computers can reach it, or only this one (and who logs in to it with SSH). */
    network: boolean
    password: string
    name: string
}

/** What the server needs from the app. */
export interface ServerParts {
    source: () => ScreenSource
    jpeg: (frame: Frame, rect: Rect, quality: number) => Promise<Buffer>
    approve: (viewer: Viewer) => Promise<boolean>
    /** Null while viewers may only look. */
    input: () => ScreenInput | null
    clipboard: (text: string) => void
}

/** How many can be connected at once, those that haven't logged in included. */
const VIEWERS_MAX = 10

/** Shares this screen with VNC viewers. */
export class ScreenServer {
    viewers$ = new Subject<Viewer[]>()
    /** A line for the list of what happened. */
    event$ = new Subject<string>()
    /** The server ended by itself. */
    failed$ = new Subject<Error>()

    private server: Server | null = null
    private connected = new Set<Viewer>()
    private source: ScreenSource | null = null
    private frame: Frame | null = null
    private waiting: { resolve: (frame: Frame) => void, reject: (error: Error) => void }[] = []
    private attempts = new LoginAttempts()
    /** Whose turn it is: two people moving one pointer only gets in the way. */
    private controlling: { viewer: Viewer, input: ScreenInput } | null = null

    constructor (private options: ServerOptions, private parts: ServerParts) { }

    get viewers (): Viewer[] {
        return [...this.connected].filter(x => x.watching)
    }

    get port (): number {
        const address = this.server?.address()
        return address && typeof address === 'object' ? address.port : this.options.port
    }

    start (): Promise<void> {
        return new Promise((resolve, reject) => {
            const server = createServer(socket => {
                if (this.connected.size >= VIEWERS_MAX) {
                    socket.destroy()
                    return
                }
                this.connected.add(new Viewer(socket, this.host))
            })
            server.on('error', (error: Error & { code?: string }) => {
                if (this.server) {
                    this.stop()
                    this.failed$.next(error)
                    return
                }
                reject(new Error(error.code === 'EADDRINUSE'
                    ? `Port ${this.options.port} is taken, often by the system's own screen sharing. Choose another, such as ${this.options.port + 1}.`
                    : error.code === 'EACCES' ? `The system doesn't let NexTerm use port ${this.options.port}. Choose one above 1024.` : error.message))
            })
            server.listen({ port: this.options.port, host: this.options.network ? undefined : '127.0.0.1' }, () => {
                this.server = server
                resolve()
            })
        })
    }

    stop (): void {
        this.server?.close()
        this.server = null
        for (const viewer of [...this.connected]) {
            viewer.close('sharing was stopped')
        }
        this.stopCapture(new Error('Sharing was stopped.'))
    }

    /** Control was turned off, or the viewer is gone. */
    releaseControl (): void {
        this.controlling?.input.releaseAll()
        this.controlling = null
    }

    sendClipboard (text: string): void {
        this.viewers.forEach(x => x.sendClipboard(text))
    }

    private readonly host: ViewerHost = {
        password: () => this.options.password,
        attempts: this.attempts,
        approve: viewer => this.parts.approve(viewer),
        screen: () => this.screen(),
        name: this.options.name,
        jpeg: this.parts.jpeg,
        input: (viewer, input) => this.input(viewer, input),
        joined: viewer => {
            this.event$.next(`${viewer.address} is watching`)
            this.viewers$.next(this.viewers)
        },
        left: (viewer, reason) => {
            this.connected.delete(viewer)
            if (this.controlling?.viewer === viewer) {
                this.releaseControl()
            }
            this.event$.next(`${viewer.address} ${reason}`)
            this.viewers$.next(this.viewers)
            if (!this.connected.size) {
                this.stopCapture(new Error('Nobody is watching.'))
            }
        },
    }

    private input (viewer: Viewer, event: ViewerInput): void {
        const input = this.parts.input()
        if (!input) {
            return
        }
        if (event.type === 'clipboard') {
            this.parts.clipboard(event.text)
            return
        }
        if (this.controlling?.viewer !== viewer) {
            // Someone who only moves the pointer doesn't take over from someone who works.
            if (this.controlling && event.type === 'pointer' && !event.buttons) {
                return
            }
            this.releaseControl()
            this.controlling = { viewer, input }
        }
        try {
            if (event.type === 'key') {
                input.key(event.keysym, event.down)
            } else if (this.frame && this.source) {
                input.pointer(event, this.frame, this.source.area())
            }
        } catch (error) {
            this.event$.next(`The system refused a key or a click: ${error instanceof Error ? error.message : String(error)}`)
        }
    }

    /** The screen now. Captured only while someone is there. */
    private screen (): Promise<Frame> {
        if (this.frame) {
            return Promise.resolve(this.frame)
        }
        const first = new Promise<Frame>((resolve, reject) => { this.waiting.push({ resolve, reject }) })
        if (!this.source) {
            const source = this.source = this.parts.source()
            const failed = (error: Error) => {
                if (this.source === source) {
                    this.event$.next(error.message)
                    this.stopCapture(error)
                    this.viewers.forEach(x => x.close('lost the picture: the system ended the screen capture'))
                }
            }
            source.start(frame => {
                if (this.source !== source) {
                    return
                }
                this.frame = frame
                this.waiting.splice(0).forEach(x => x.resolve(frame))
                this.viewers.forEach(x => x.show(frame))
            }, failed).catch(error => failed(error instanceof Error ? error : new Error(String(error))))
        }
        return first
    }

    private stopCapture (why: Error): void {
        this.releaseControl()
        this.source?.stop()
        this.source = null
        this.frame = null
        this.waiting.splice(0).forEach(x => x.reject(why))
    }
}
