import { ByteLink } from './byteLink'

const OPEN = 'open'
const CLOSED = 'closed'

/** A connection in the shape noVNC knows: that of a WebSocket. */
export class LinkChannel {
    // noVNC looks for all of these on the object itself.
    binaryType = 'arraybuffer'
    protocol = ''
    readyState = OPEN
    onopen: (() => void) | null = null
    onmessage: ((event: { data: ArrayBuffer }) => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    onclose: ((event: { code: number, reason: string }) => void) | null = null
    /** Why the connection ended, when the network said so. */
    reason: string | undefined
    private early: ArrayBuffer[] = []

    constructor (private link: ByteLink) {
        link.data$.subscribe(data => {
            // A copy: the network may use its own memory again.
            const copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
            if (this.onmessage) {
                this.deliverEarly()
                this.onmessage({ data: copy })
            } else {
                this.early.push(copy)
            }
        })
        link.closed$.subscribe(reason => this.ended(reason))
    }

    /** What the server said before noVNC was listening. */
    deliverEarly (): void {
        for (const data of this.early.splice(0)) {
            this.onmessage?.({ data })
        }
    }

    send (data: Uint8Array | ArrayBuffer): void {
        if (this.readyState === OPEN) {
            // noVNC uses its buffer again right after this.
            this.link.write(Uint8Array.from(new Uint8Array(data as ArrayBuffer)))
        }
    }

    close (): void {
        if (this.readyState === OPEN) {
            this.link.close()
            this.ended(undefined)
        }
    }

    private ended (reason: string | undefined): void {
        if (this.readyState === CLOSED) {
            return
        }
        this.readyState = CLOSED
        this.reason = reason
        // Not from within noVNC's own call.
        queueMicrotask(() => this.onclose?.({ code: 1000, reason: reason ?? '' }))
    }
}
