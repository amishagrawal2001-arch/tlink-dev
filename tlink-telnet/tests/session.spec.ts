import { TelnetSession } from '../src/session'

const logger = { info () {}, debug () {}, warn () {}, error () {} }
const injector: any = { get: () => ({ create: () => logger, attach () {}, forget () {} }) }

const IAC = 255, SB = 250, SE = 240, WILL = 251, WONT = 252, DO = 253, DONT = 254
const ECHO = 1, SGA = 3, TTYPE = 24, NAWS = 31

const bytes = (...parts: (string|number|number[])[]) => Buffer.concat(parts.map(p => Buffer.from(typeof p === 'number' ? [p] : p as any)))

/** The answers to the first command, which starts the telnet protocol. */
const HELLO = bytes([IAC, DO, SGA], [IAC, WILL, TTYPE], [IAC, WILL, NAWS])

/** A telnet session whose socket is this test. */
function setUp (inputMode: string|null = null, options: any = {}) {
    const session: any = new TelnetSession(injector, { options: { host: 'leaf1', inputMode, input: {}, scripts: [], ...options } } as any)
    let sent = Buffer.alloc(0)
    let screen = ''
    const raw: Buffer[] = []
    session.socket = { write: (d: Buffer) => { sent = Buffer.concat([sent, d]) }, destroy () {} }
    session.open = true
    session.releaseInitialDataBuffer()
    session.output$.subscribe((d: string) => { screen += d })
    session.binaryOutput$.subscribe((d: Buffer) => raw.push(d))
    session.streamProcessor.start()
    return {
        session,
        receive: (...parts: (string|number|number[])[]) => session.onData(bytes(...parts)),
        type: (text: string) => session.feedFromTerminal(Buffer.from(text)),
        /** What was sent since the last look. */
        sent: () => {
            const result = sent
            sent = Buffer.alloc(0)
            return result
        },
        /** What was shown since the last look. */
        shown: () => {
            const result = screen
            screen = ''
            return result
        },
        raw: () => Buffer.concat(raw),
    }
}

describe('telnet commands', () => {
    test('are taken out wherever they are in a packet, and answered', () => {
        const t = setUp()
        t.receive('Welcome\r\n', [IAC, WILL, SGA], 'User', [IAC, WILL, ECHO], ': ')
        expect(t.shown()).toBe('Welcome\r\nUser: ')
        // WILL SGA answers our own request
        expect(t.sent()).toEqual(bytes(HELLO as any, [IAC, DO, ECHO]))
    })

    test('work when a packet ends in the middle of one', () => {
        const stream = bytes([IAC, DO, NAWS], 'a', [IAC, SB, TTYPE, 1, IAC, SE], 'b', [IAC, IAC], 'c', [IAC, WILL, ECHO], 'd')
        const whole = setUp()
        whole.receive(stream as any)
        const answers = whole.sent()
        expect(answers.includes('XTERM-256COLOR')).toBe(true)
        expect(whole.raw()).toEqual(bytes('ab', 0xff, 'cd'))
        for (let cut = 1; cut < stream.length; cut++) {
            const t = setUp()
            t.receive(stream.subarray(0, cut) as any)
            t.receive(stream.subarray(cut) as any)
            expect(t.raw()).toEqual(bytes('ab', 0xff, 'cd'))
            expect(t.sent()).toEqual(answers)
        }
        const slow = setUp()
        stream.forEach(byte => slow.receive(byte))
        expect(slow.raw()).toEqual(bytes('ab', 0xff, 'cd'))
        expect(slow.sent()).toEqual(answers)
    })

    test('without an option (go ahead, end of record) don\'t take a letter with them', () => {
        const t = setUp()
        t.receive([IAC, WILL, SGA], 'leaf1> ', [IAC, 249], 'show', [IAC, 239], ' version', [IAC, 241])
        expect(t.shown()).toBe('leaf1> show version')
    })

    test('an escaped 0xff inside a suboption belongs to it', () => {
        const t = setUp()
        t.receive([IAC, WILL, SGA], [IAC, SB, 200, IAC, IAC, SE, 65, IAC, SE], 'text')
        expect(t.shown()).toBe('text')
    })

    test('a suboption without an end gives the text back', () => {
        const t = setUp()
        t.receive([IAC, WILL, SGA], [IAC, SB, 200], 'line of text\r\n'.repeat(200))
        expect(t.shown()).toContain('line of text\r\n'.repeat(200))
        t.receive('more')
        expect(t.shown()).toBe('more')
    })

    test('a suboption cut off by another command', () => {
        const t = setUp()
        t.receive([IAC, WILL, SGA], [IAC, SB, TTYPE, 1], [IAC, WILL, ECHO], 'text')
        expect(t.shown()).toBe('text')
        expect(t.sent().includes(bytes([IAC, DO, ECHO]))).toBe(true)
    })

    test('an unknown option is refused', () => {
        const t = setUp()
        t.receive([IAC, WILL, 200], [IAC, DO, 200])
        expect(t.sent()).toEqual(bytes(HELLO as any, [IAC, DONT, 200], [IAC, WONT, 200]))
    })
})

describe('a 0xff that is sent', () => {
    test('is doubled in telnet, so that it isn\'t a command', () => {
        const t = setUp()
        t.receive([IAC, DO, NAWS])
        t.sent()
        t.session.write(bytes('a', 0xff, 0xfd, 'b'))
        expect(t.sent()).toEqual(bytes('a', 0xff, 0xff, 0xfd, 'b'))
        t.session.resize(255, 50)
        expect(t.sent()).toEqual(bytes([IAC, SB, NAWS, 0, 255, 255, 0, 50, IAC, SE]))
    })

    test('goes out as it is on a raw socket', () => {
        const t = setUp()
        t.receive('hello')
        t.session.write(bytes(0xff, 'b'))
        expect(t.sent()).toEqual(bytes(0xff, 'b'))
    })
})

describe('plain text', () => {
    test('is passed on packet by packet, byte for byte', () => {
        const t = setUp()
        const all = Buffer.from(Array.from({ length: 251 }, (_, i) => i).filter(b => b < 0x80))
        t.receive(all as any)
        t.receive('leaf1> ')
        expect(t.raw()).toEqual(bytes(all as any, 'leaf1> '))
        expect(t.sent()).toHaveLength(0)
    })

    test('data with a 0xff in it doesn\'t become telnet', () => {
        const t = setUp()
        t.receive('data', [0xff, 0x00, 0x41], 'x')
        t.receive([IAC, WILL, ECHO], 'y')
        t.receive('z', 0xff)
        expect(t.raw()).toEqual(bytes('data', [0xff, 0x00, 0x41], 'x', [IAC, WILL, ECHO], 'yz', 0xff))
        expect(t.sent()).toHaveLength(0)
    })

    test('a 0xff at the very end is not lost', async () => {
        const t = setUp()
        t.receive('a', 0xff)
        expect(t.raw()).toEqual(bytes('a'))
        await t.session.destroy()
        expect(t.raw()).toEqual(bytes('a', 0xff))
    })

    test('a letter cut in two is whole again', () => {
        const t = setUp()
        const text = Buffer.from('Zürich – Kraków ✓')
        text.forEach(byte => t.receive(byte))
        expect(t.shown()).toBe('Zürich – Kraków ✓')
    })
})

describe.each(['local-echo', 'readline'])('typing with "%s"', inputMode => {
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    test('a password is not shown when the server takes over the echo', () => {
        const t = setUp(inputMode)
        t.receive([IAC, WILL, SGA], [IAC, WILL, ECHO], 'Password: ')
        jest.advanceTimersByTime(1000)
        expect(t.shown()).toBe('Password: ')
        t.sent()
        t.type('s')
        t.type('3')
        t.type('c\r')
        jest.advanceTimersByTime(1000)
        expect(t.shown()).toBe('')
        expect(t.sent().toString()).toBe('s3c\r')
    })

    test('what the server echoes is shown once', () => {
        const t = setUp(inputMode)
        t.receive([IAC, WILL, SGA], [IAC, WILL, ECHO], 'leaf1> ')
        t.shown()
        t.type('ls')
        t.receive('ls')
        jest.advanceTimersByTime(1000)
        expect(t.shown()).toBe('ls')
    })

    test('typing is shown again after the server gives the echo back', () => {
        const t = setUp(inputMode)
        t.receive('User: ')
        jest.advanceTimersByTime(1000)
        t.type('admin\r')
        t.receive([IAC, WILL, ECHO], 'Password: ')
        t.type('s3c\r')
        expect(t.shown()).not.toContain('s3c')
        t.receive([IAC, WONT, ECHO], '\r\nleaf1> ')
        jest.advanceTimersByTime(1000)
        t.sent()
        t.shown()
        t.type('dir')
        expect(t.shown()).toContain('r')
        t.type('\r')
        expect(t.sent().toString()).toMatch(/^dir[\r\n]$/)
    })

    test('also when the server asked for our echo before', () => {
        const t = setUp(inputMode)
        t.receive([IAC, DO, ECHO], [IAC, WILL, ECHO], 'Password: ')
        // The answer to our WONT, and later the end of the password
        t.receive([IAC, DONT, ECHO])
        t.shown()
        t.type('s3c')
        expect(t.shown()).toBe('')
        t.receive([IAC, WONT, ECHO])
        jest.advanceTimersByTime(1000)
        t.shown()
        t.type('x')
        expect(t.shown()).toContain('x')
    })

    test('without telnet nothing changes', () => {
        const t = setUp(inputMode)
        t.receive('> ')
        jest.advanceTimersByTime(1000)
        t.shown()
        t.type('dir\r')
        expect(t.shown()).toContain('dir')
        expect(t.sent().toString()).toMatch(/^dir[\r\n]$/)
    })
})

test('text typed before the server takes over is not lost', () => {
    const t = setUp('readline')
    t.type('adm')
    expect(t.sent()).toHaveLength(0)
    t.receive([IAC, WILL, ECHO])
    t.type('in\r')
    expect(t.sent().toString('latin1')).toMatch(/adm.*in\r$/s)
})

test('hex input stays hex input', () => {
    const t = setUp('readline-hex')
    t.receive([IAC, WILL, ECHO])
    t.sent()
    t.type('0x41 42\r')
    expect(t.sent().toString()).toBe('AB')
})
