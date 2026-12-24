import * as os from 'os'
import { Subject, Observable } from 'rxjs'
import { SessionMiddleware } from '../api/middleware'

const BEL = 0x07
const ESC = 0x1b
const OSC_START = 0x5d // ESC ]
const STRING_END = 0x5c // ESC \

/** The longest sequence read across chunks (a clipboard write can be long). A longer one is ignored. */
const MAX_SEQUENCE_LENGTH = 1024 * 1024

const CURRENT_DIR = 'CurrentDir='

/**
 * Reads the sequences that report the current directory or set the clipboard.
 * It only reads along: every chunk is passed on at once and as it came, also
 * when it ends in the middle of a sequence.
 */
export class OSCProcessor extends SessionMiddleware {
    get cwdReported$ (): Observable<string> { return this.cwdReported }
    get copyRequested$ (): Observable<string> { return this.copyRequested }

    private cwdReported = new Subject<string>()
    private copyRequested = new Subject<string>()

    /** What came in so far of a sequence that hasn't ended yet, or null outside of one. */
    private sequence: Buffer[]|null = null
    private sequenceLength = 0
    /** The last byte was an ESC. */
    private escaped = false

    feedFromSession (data: Buffer): void {
        this.read(data)
        super.feedFromSession(data)
    }

    close (): void {
        this.cwdReported.complete()
        this.copyRequested.complete()
        super.close()
    }

    private read (data: Buffer): void {
        let position = 0
        while (position < data.length) {
            if (this.escaped) {
                this.escaped = false
                if (data[position] === OSC_START) {
                    this.sequence = []
                    this.sequenceLength = 0
                    position++
                } else if (this.sequence && data[position] === STRING_END) {
                    this.endSequence()
                    position++
                } else {
                    // Another kind of sequence; the one before it had no end
                    this.sequence = null
                }
            }
            if (!this.sequence) {
                const next = data.indexOf(ESC, position)
                if (next === -1) {
                    return
                }
                this.escaped = true
                position = next + 1
                continue
            }

            let end = position
            while (end < data.length && data[end] !== BEL && data[end] !== ESC) {
                end++
            }
            this.addToSequence(data.subarray(position, end))
            if (data[end] === BEL) {
                this.endSequence()
            } else if (data[end] === ESC) {
                this.escaped = true
            }
            position = end + 1
        }
    }

    private addToSequence (data: Buffer): void {
        this.sequenceLength += data.length
        if (this.sequenceLength > MAX_SEQUENCE_LENGTH) {
            this.sequence = null
            return
        }
        this.sequence?.push(data)
    }

    private endSequence (): void {
        const text = Buffer.concat(this.sequence ?? []).toString()
        this.sequence = null

        const [code, ...params] = text.split(';')
        if (parseInt(code) === 1337) {
            const param = params.join(';')
            if (param.startsWith(CURRENT_DIR)) {
                let reportedCWD = param.substring(CURRENT_DIR.length)
                if (reportedCWD.startsWith('~')) {
                    reportedCWD = os.homedir() + reportedCWD.substring(1)
                }
                this.cwdReported.next(reportedCWD)
            } else {
                console.debug('Unsupported OSC 1337 parameter:', param)
            }
        } else if (parseInt(code) === 52) {
            const [selection, content] = params as (string|undefined)[]
            // "?" asks what's in the clipboard. That isn't told, and it's nothing to copy either.
            if ((selection === 'c' || selection === '') && content && content !== '?') {
                const copied = Buffer.from(content, 'base64').toString()
                if (copied) {
                    this.copyRequested.next(copied)
                }
            }
        }
    }
}
