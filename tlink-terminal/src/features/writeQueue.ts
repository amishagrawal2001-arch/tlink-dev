/**
 * Writes chunks one after another, in the order they came in. Writes that are
 * all started at once can land in any order, and closing the file right after
 * starting the last one loses it.
 */
export class WriteQueue {
    private last = Promise.resolve()
    private error: Error|null = null

    constructor (
        private write: (chunk: Buffer) => Promise<void>,
        /** Called once, for the first write that fails; nothing is written after it. */
        private onFailure: (error: Error) => void,
    ) { }

    push (chunk: Buffer): void {
        this.last = this.last.then(async () => {
            if (this.error) {
                return
            }
            try {
                await this.write(chunk)
            } catch (error) {
                this.error = error instanceof Error ? error : new Error(String(error))
                this.onFailure(this.error)
            }
        })
    }

    /** Resolves once everything is written, rejects when a write failed. */
    async finish (): Promise<void> {
        await this.last
        if (this.error) {
            throw this.error
        }
    }
}
