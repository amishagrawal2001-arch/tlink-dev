import * as os from 'os'
import { BaseSession } from '../src/session'

const logger: any = { info () {}, debug () {}, warn () {}, error () {} }

class TestSession extends BaseSession {
    chunks: string[] = []
    copies: string[] = []
    directories: string[] = []

    constructor () {
        super(logger)
        this.open = true
        this.releaseInitialDataBuffer()
        this.output$.subscribe(d => this.chunks.push(d))
        this.oscProcessor.copyRequested$.subscribe(c => this.copies.push(c))
        this.oscProcessor.cwdReported$.subscribe(c => this.directories.push(c))
    }

    receive (...chunks: (string|Buffer)[]) {
        for (const chunk of chunks) {
            this.emitOutput(Buffer.from(chunk as any))
        }
        return this
    }

    async start () {}
    write () {}
    resize () {}
    kill () {}
    async gracefullyKillProcess () {}
    supportsWorkingDirectory () { return false }
    async getWorkingDirectory () { return null }
}

const base64 = (text: string) => Buffer.from(text).toString('base64')

describe('output around OSC sequences', () => {
    // An error in the middle of a chunk only shows up on the process
    let errors: any[] = []
    const onError = (e: any) => errors.push(e)
    beforeEach(() => {
        errors = []
        jest.spyOn(console, 'debug').mockImplementation(() => undefined)
        jest.useFakeTimers()
    })
    afterEach(() => {
        try {
            jest.runOnlyPendingTimers()
        } catch (e) {
            onError(e)
        }
        jest.useRealTimers()
        jest.restoreAllMocks()
        expect(errors).toEqual([])
    })

    test.each([
        ['a bell, then half a title', ['line 1\r\nline 2\x07\r\n\x1b]0;admin@le', 'af1\x07leaf1$ ']],
        ['half titles in a row', ['\x1b]0;a', 'bc\x07 80 lines of output \x1b]0;d', 'ef\x07 more']],
        ['the ESC \\ at the end cut in two', ['\x07\x1b]8;;file:///srv/a.txt\x1b', '\\a.txt\x1b]8;;\x1b\\\r\n']],
        ['the ESC ] at the start cut in two', ['text\x07\x1b', ']0;leaf1\x07leaf1$ ']],
        ['a sequence that never ends', ['\x07one \x1b]0;never', ' ends, more text', '\r\nand more\r\n']],
        ['no data in a clipboard write', ['line A\r\n\x1b]52;c\x07line B\r\n']],
        ['nothing at all', ['\x1b]', '\x07', '\x1b]\x1b\\', '\x1b', '\x1b\x1b', '\x07']],
    ])('every chunk is shown at once and as it came: %s', (_name, chunks) => {
        const session = new TestSession()
        chunks.forEach((chunk, i) => {
            session.receive(chunk)
            expect(session.chunks).toEqual(chunks.slice(0, i + 1))
        })
    })

    test('any text cut anywhere comes out whole', () => {
        const text = 'a\x07\x1b]0;admin@leaf1\x07leaf1$ \x1b[31mred\x1b[0m \x1b]8;;http://192.0.2.1\x1b\\link\x1b]8;;\x1b\\ \x1b]52;c;aGk=\x07end\x1b]1337;CurrentDir=/srv\x07'
        for (let size = 1; size < text.length; size++) {
            const session = new TestSession()
            const chunks = text.match(new RegExp(`[^]{1,${size}}`, 'g'))!
            session.receive(...chunks)
            expect(session.chunks).toEqual(chunks)
            expect(session.copies).toEqual(['hi'])
            expect(session.directories).toEqual(['/srv'])
        }
    })
})

describe('clipboard writes (OSC 52)', () => {
    test('in one chunk, with either end', () => {
        expect(new TestSession().receive(`\x1b]52;c;${base64('one')}\x07`, `\x1b]52;;${base64('two')}\x1b\\`).copies).toEqual(['one', 'two'])
    })

    test('a long one that arrives in pieces', () => {
        const text = 'show running-config\n'.repeat(5000)
        const sequence = Buffer.from(`\x1b]52;c;${base64(text)}\x07`)
        const session = new TestSession()
        for (let i = 0; i < sequence.length; i += 4096) {
            session.receive(sequence.subarray(i, i + 4096))
        }
        expect(session.copies).toEqual([text])
    })

    test('a question, or nothing, doesn\'t touch the clipboard', () => {
        expect(new TestSession().receive('\x1b]52;c;?\x07', '\x1b]52;c;\x07', '\x1b]52;c\x07', '\x1b]52\x07').copies).toEqual([])
    })

    test('after bells and other sequences', () => {
        expect(new TestSession().receive('\x07\x07\x1b[1m\x1b]52;c;aGk=\x07').copies).toEqual(['hi'])
        expect(new TestSession().receive('\x1b]0;no end \x1b]52;c;aGk=\x07').copies).toEqual(['hi'])
    })

    test('one without an end is given up, and the next one works', () => {
        const session = new TestSession()
        session.receive('\x1b]52;c;')
        for (let i = 0; i < 20; i++) {
            session.receive('A'.repeat(100000))
        }
        session.receive('\x07', '\x1b]52;c;aGk=\x07')
        expect(session.copies).toEqual(['hi'])
        expect(session.chunks).toHaveLength(23)
    })
})

describe('current directory', () => {
    test('is read, also across chunks and with a "=" in it', () => {
        expect(new TestSession().receive('\x1b]1337;CurrentDir=/srv/a', '=b;c\x07').directories).toEqual(['/srv/a=b;c'])
        expect(new TestSession().receive('\x1b]1337;CurrentDir=~/x\x07').directories).toEqual([os.homedir() + '/x'])
    })
})
