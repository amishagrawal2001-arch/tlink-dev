import { randomBytes } from 'crypto'
import { AutoSudoPasswordMiddleware } from '../../tlink-auto-sudo-password/src/decorator'

const saved = randomBytes(6).toString('hex')
const PROMPT = '[sudo] password for admin: '

function setUp () {
    let loaded: () => void = () => null
    const loading = new Promise<void>(resolve => { loaded = resolve })
    const middleware = new AutoSudoPasswordMiddleware(
        { options: { user: 'admin', host: 'leaf1' } } as any,
        { loadPassword: async () => { await loading; return saved } } as any,
    )
    let screen = ''
    let sent = ''
    middleware.outputToTerminal$.subscribe(d => { screen += d.toString() })
    middleware.outputToSession$.subscribe(d => { sent += d.toString() })
    return {
        print: (text: string) => middleware.feedFromSession(Buffer.from(text)),
        type: (text: string) => middleware.feedFromTerminal(Buffer.from(text)),
        load: async () => {
            loaded()
            await new Promise(resolve => setImmediate(resolve))
        },
        get offered () { return screen.includes('Press Enter to type the saved password') },
        get screen () { return screen },
        get sent () { return sent },
    }
}

/** What is left on the last line once the backspaces have done their work. */
function lastLine (screen: string) {
    const line: string[] = []
    let column = 0
    for (const char of screen.replace(/\x1b\[[\d;]*m/g, '')) {
        if (char === '\b') {
            column--
        } else if (char === '\n' || char === '\r') {
            line.length = column = 0
        } else {
            line[column++] = char
        }
    }
    return line.join('').trimEnd()
}

test('Enter at the prompt sends the saved password', async () => {
    const t = setUp()
    t.print(PROMPT)
    await t.load()
    expect(t.offered).toBe(true)
    t.type('\r')
    expect(t.sent).toBe(saved + '\n')
})

test('not after sudo timed out: Enter is only Enter at the shell', async () => {
    const t = setUp()
    t.print(PROMPT)
    await t.load()
    t.print('\r\nsudo: timed out reading password\r\nadmin@leaf1:~$ ')
    expect(lastLine(t.screen)).toBe('admin@leaf1:~$')
    t.type('\r')
    expect(t.sent).toBe('\r')
})

test('the hint is gone from the prompt once something else is printed', async () => {
    const t = setUp()
    t.print(PROMPT)
    await t.load()
    t.print('x')
    expect(lastLine(t.screen)).toBe(PROMPT + 'x')
})

test('a password that comes too late is not offered', async () => {
    const printed = setUp()
    printed.print(PROMPT)
    printed.print('\r\nsudo: timed out reading password\r\nadmin@leaf1:~$ ')
    await printed.load()
    expect(printed.offered).toBe(false)
    printed.type('\r')
    expect(printed.sent).toBe('\r')

    const typed = setUp()
    typed.print(PROMPT)
    typed.type('a')
    await typed.load()
    expect(typed.offered).toBe(false)
    typed.type('\r')
    expect(typed.sent).toBe('a\r')
})

test('an empty piece of output changes nothing, and typing takes the offer back', async () => {
    const t = setUp()
    t.print(PROMPT)
    await t.load()
    t.print('')
    t.type('a')
    t.type('\r')
    expect(t.sent).toBe('a\r')
    expect(lastLine(t.screen)).toBe(PROMPT.trimEnd())
})

test('the next prompt offers it again', async () => {
    const t = setUp()
    t.print(PROMPT)
    await t.load()
    t.print('\r\nSorry, try again.\r\n' + PROMPT)
    await t.load()
    t.type('\r')
    expect(t.sent).toBe(saved + '\n')
})
