import * as net from 'net'

/** How often a broken connection is looked at. */
const LOOK_EVERY_MS = 5000
/** How long the device may take to accept a connection. */
const ANSWER_MS = 3000
/** For this long after its start, gnmic itself tries again every few seconds. */
const EAGER_MS = 30_000
/** gnmic's port when none is given. */
const DEFAULT_PORT = 57400

/** Whether something accepts connections there. It logs in nowhere. */
export function answers (host: string, port: number | undefined): Promise<boolean> {
    return new Promise(resolve => {
        const socket = net.connect({ host: host.replace(/^\[(.*)\]$/, '$1'), port: port ?? DEFAULT_PORT })
        const done = (up: boolean) => {
            socket.destroy()
            resolve(up)
        }
        socket.setTimeout(ANSWER_MS, () => done(false))
        socket.once('connect', () => done(true))
        socket.once('error', () => done(false))
    })
}

/**
 * Tells when a new gnmic would have the values back sooner than the running
 * one. That one waits longer after each failure, up to two minutes, also when
 * the network has been back for long. And after a computer has slept, its
 * connection may be dead without either side saying so.
 */
export class ReconnectWatch {
    private readonly startedAt = Date.now()
    private readonly timer: ReturnType<typeof setInterval>
    private broken = false
    private wasAway = false
    private firstValueAt = 0
    private lastValueAt = 0
    private looking = false
    private stopped = false

    /**
     * `everySec` is the shortest interval at which values come, or null when
     * they only come on a change: silence says nothing then.
     */
    constructor (
        private readonly isUp: () => Promise<boolean>,
        private readonly everySec: number | null,
        private readonly startAfresh: () => void,
    ) {
        this.timer = setInterval(() => void this.look(), LOOK_EVERY_MS)
    }

    /** A value has come: all is well. */
    value (): void {
        this.lastValueAt = Date.now()
        this.firstValueAt ||= this.lastValueAt
        this.broken = false
        this.wasAway = false
    }

    /** gnmic has lost the device, or can't reach it. */
    lost (): void {
        this.broken = true
    }

    stop (): void {
        this.stopped = true
        clearInterval(this.timer)
    }

    /** Values came regularly, and don't any more. A device that sent something only once isn't silent. */
    private get silent (): boolean {
        if (this.everySec === null) { return false }
        const every = this.everySec * 1000
        return this.lastValueAt - this.firstValueAt >= 2 * every && Date.now() - this.lastValueAt > 3 * every + 10_000
    }

    private async look (): Promise<void> {
        const { silent, lastValueAt } = this
        if (this.looking || !this.broken && !silent) { return }
        this.looking = true
        const up = await this.isUp()
        this.looking = false
        // It may have come back by itself meanwhile.
        if (this.stopped || this.lastValueAt !== lastValueAt) { return }
        if (!up) {
            this.wasAway = true
        } else if (this.wasAway || silent || Date.now() - this.startedAt > EAGER_MS) {
            this.stop()
            this.startAfresh()
        }
    }
}
