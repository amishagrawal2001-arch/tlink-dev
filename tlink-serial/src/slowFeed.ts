/**
 * How long to wait after each byte: twice the time it takes on the line (up to
 * 12 bits with parity and stop bits), so that the device can deal with it.
 */
export function byteDelay (baudRate: number): number {
    return Math.max(2, Math.ceil(2 * 12 * 1000 / (baudRate || 9600)))
}

/**
 * Hands data over byte by byte, with a pause after each. Without the pauses the
 * port puts everything that waits into one write again.
 */
export class SlowFeed {
    private waiting = Buffer.alloc(0)
    private timer: ReturnType<typeof setTimeout>|null = null

    constructor (
        private write: (byte: Buffer) => void,
        /** Read before every pause: it can be changed while the port is open. */
        private getBaudRate: () => number,
    ) { }

    push (data: Buffer): void {
        this.waiting = Buffer.concat([this.waiting, data])
        if (!this.timer) {
            this.next()
        }
    }

    stop (): void {
        this.waiting = Buffer.alloc(0)
        if (this.timer) {
            clearTimeout(this.timer)
            this.timer = null
        }
    }

    private next (): void {
        this.timer = null
        if (!this.waiting.length) {
            return
        }
        const byte = this.waiting.subarray(0, 1)
        this.waiting = this.waiting.subarray(1)
        this.timer = setTimeout(() => this.next(), byteDelay(this.getBaudRate()))
        this.write(byte)
    }
}
