/** The bytes a viewer sends, taken in the portions the protocol has. */
export class ByteReader {
    private chunks: Buffer[] = []
    private size = 0
    private waiting: { count: number, resolve: (data: Buffer) => void, reject: (error: Error) => void } | null = null
    private ended: Error | null = null

    push (data: Buffer): void {
        if (this.ended) {
            return
        }
        this.chunks.push(data)
        this.size += data.length
        this.serve()
    }

    end (reason: Error): void {
        if (this.ended) {
            return
        }
        this.ended = reason
        this.waiting?.reject(reason)
        this.waiting = null
    }

    /** How much has arrived and wasn't taken yet. */
    get pending (): number {
        return this.size
    }

    read (count: number): Promise<Buffer> {
        if (this.ended) {
            return Promise.reject(this.ended)
        }
        return new Promise((resolve, reject) => {
            this.waiting = { count, resolve, reject }
            this.serve()
        })
    }

    private serve (): void {
        if (!this.waiting || this.size < this.waiting.count) {
            return
        }
        const { count, resolve } = this.waiting
        const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks)
        this.waiting = null
        this.chunks = count < all.length ? [all.subarray(count)] : []
        this.size = all.length - count
        resolve(all.subarray(0, count))
    }
}
