/** One server-sent event. */
export interface SseEvent {
    event: string
    data: string
    id?: string
}

/**
 * Incremental text/event-stream parser: feed it chunks as they arrive, get
 * back the events completed so far. Handles \n, \r\n and \r line endings,
 * multi-line data and comment lines.
 */
export class SseParser {
    private buffer = ''
    private event = ''
    private data: string[] = []
    private id: string | undefined

    feed (chunk: string): SseEvent[] {
        this.buffer += chunk
        const events: SseEvent[] = []
        for (;;) {
            const match = /\r\n|\r|\n/.exec(this.buffer)
            if (!match) {
                break
            }
            // A lone \r at the end may be the first half of \r\n.
            if (match[0] === '\r' && match.index === this.buffer.length - 1) {
                break
            }
            const line = this.buffer.slice(0, match.index)
            this.buffer = this.buffer.slice(match.index + match[0].length)
            const done = this.line(line)
            if (done) {
                events.push(done)
            }
        }
        return events
    }

    /** Whatever event is still open when the stream ends. */
    end (): SseEvent[] {
        const rest = this.buffer
        this.buffer = ''
        const events = rest ? this.feed(`${rest}\n\n`) : []
        const last = this.line('')
        return last ? [...events, last] : events
    }

    private line (line: string): SseEvent | null {
        if (line === '') {
            if (!this.data.length) {
                this.event = ''
                return null
            }
            const event: SseEvent = { event: this.event || 'message', data: this.data.join('\n'), id: this.id }
            this.event = ''
            this.data = []
            return event
        }
        if (line.startsWith(':')) {
            return null
        }
        const colon = line.indexOf(':')
        const field = colon < 0 ? line : line.slice(0, colon)
        let value = colon < 0 ? '' : line.slice(colon + 1)
        if (value.startsWith(' ')) {
            value = value.slice(1)
        }
        if (field === 'data') {
            this.data.push(value)
        } else if (field === 'event') {
            this.event = value
        } else if (field === 'id') {
            this.id = value
        }
        return null
    }
}
