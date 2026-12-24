import { ConfigProxy } from '../../tlink-core/src/services/config.service'
import { LoginScriptsSettingsComponent } from '../src/components/loginScriptsSettings.component'
import { LoginScriptProcessor } from '../src/middleware/loginScriptProcessing'

const logger: any = { info () {}, debug () {}, warn () {}, error () {} }

function setUp (scripts: any[]) {
    const processor = new LoginScriptProcessor(logger, { scripts })
    let sent: string[] = []
    let screen = ''
    processor.outputToSession$.subscribe(d => sent.push(d.toString()))
    processor.outputToTerminal$.subscribe(d => { screen += d.toString() })
    processor.executeUnconditionalScripts()
    return {
        receive: (...chunks: string[]) => chunks.forEach(c => processor.feedFromSession(Buffer.from(c))),
        type: (text: string) => processor.feedFromTerminal(Buffer.from(text)),
        /** What was sent since the last look. */
        sent: () => {
            const result = sent
            sent = []
            return result
        },
        screen: () => screen,
    }
}

const LOGIN = [{ expect: 'login:', send: 'admin' }, { expect: 'Password:', send: 'one' }]

describe('prompts', () => {
    test('one after the other', () => {
        const t = setUp(LOGIN)
        t.receive('Welcome\r\n', 'login: ')
        expect(t.sent()).toEqual(['admin\n'])
        t.receive('admin\r\nPassword: ')
        expect(t.sent()).toEqual(['one\n'])
        t.receive('login: ', 'Password: ')
        expect(t.sent()).toEqual([])
    })

    test('that arrive in pieces', () => {
        const t = setUp(LOGIN)
        t.receive('Welcome\r\nlog')
        expect(t.sent()).toEqual([])
        t.receive('in: ')
        expect(t.sent()).toEqual(['admin\n'])
        t.receive(...'admin\r\nPassword: ')
        expect(t.sent()).toEqual(['one\n'])
        expect(t.screen()).toBe('Welcome\r\nlogin: admin\r\nPassword: ')
    })

    test('a regular expression across two pieces', () => {
        const t = setUp([{ expect: 'user(name)?: $', send: 'admin', isRegex: true }])
        t.receive('user', 'na', 'me')
        expect(t.sent()).toEqual([])
        t.receive(': ')
        expect(t.sent()).toEqual(['admin\n'])
    })

    test('the prompt that was answered doesn\'t count again', () => {
        const t = setUp([{ expect: '# ', send: 'one' }, { expect: '# ', send: 'two' }])
        // Two in one piece have always both been answered
        t.receive('leaf1#')
        t.receive(' ')
        expect(t.sent()).toEqual(['one\n'])
        t.receive('x')
        expect(t.sent()).toEqual([])
        t.receive('leaf1# ')
        expect(t.sent()).toEqual(['two\n'])
    })

    test('a lot of output in between', () => {
        const t = setUp(LOGIN)
        for (let i = 0; i < 2000; i++) {
            t.receive('a line of the banner\r\n')
        }
        t.receive('lo', 'gin:')
        expect(t.sent()).toEqual(['admin\n'])
    })
})

describe('optional scripts', () => {
    const scripts = [{ expect: 'Accept? ', send: 'yes', optional: true }, ...LOGIN]

    test('wait for their prompt behind a banner', () => {
        const t = setUp(scripts)
        t.receive('Welcome\r\n', 'Rules...\r\n', 'Accept? ')
        expect(t.sent()).toEqual(['yes\n'])
        t.receive('login: ')
        expect(t.sent()).toEqual(['admin\n'])
    })

    test('are over once a later prompt came', () => {
        const t = setUp(scripts)
        t.receive('Welcome\r\n', 'login: ')
        expect(t.sent()).toEqual(['admin\n'])
        t.receive('Accept? ')
        expect(t.sent()).toEqual([])
    })

    test('at the end of the list are over once somebody types', () => {
        const t = setUp([{ expect: 'login:', send: 'admin' }, { expect: 'Password:', send: 'one', optional: true }])
        t.receive('login: ', 'leaf1$ ')
        t.sent()
        t.type('cat notes\r')
        t.sent()
        t.receive('Password: is what the prompt says')
        expect(t.sent()).toEqual([])
    })

    test('are not over after Enter (a console waits for it) or an answer of the terminal', () => {
        const t = setUp(scripts)
        t.type('\r')
        t.type('\x1b[?1;2c')
        t.sent()
        t.receive('\r\n', 'Accept? ')
        expect(t.sent()).toEqual(['yes\n'])
    })

    test('typing doesn\'t end the ones that aren\'t optional', () => {
        const t = setUp(scripts)
        t.type('x')
        t.sent()
        t.receive('Accept? ', 'login: ')
        expect(t.sent()).toEqual(['admin\n'])
    })
})

describe('an invalid regular expression', () => {
    test('is skipped with a notice, and the output is shown', () => {
        const t = setUp([{ expect: 'login: (', send: 'x', isRegex: true }, ...LOGIN])
        t.receive('Welcome\r\n', 'login: ')
        expect(t.screen()).toContain('Welcome\r\n')
        expect(t.screen()).toContain('login: ')
        expect(t.screen().match(/"login: \(" is not a valid regular expression/g)).toHaveLength(1)
        expect(t.sent()).toEqual(['admin\n'])
    })
})

test('escape sequences', () => {
    const send = (text: string) => {
        const t = setUp([{ expect: '', send: text }])
        return t.sent()[0].slice(0, -1)
    }
    expect(send('\\x1b[A')).toBe('\x1b[A')
    expect(send('\\x03')).toBe('\x03')
    expect(send('\\u00e9\\u0041')).toBe('éA')
    expect(send('a\\tb\\n\\e')).toBe('a\tb\n\x1b')
    expect(send('C:\\\\x41\\\\new')).toBe('C:\\x41\\new')
    expect(send('\\xyz')).toBe('xyz')
})

describe('the list in the profile form', () => {
    /** The form of a telnet profile: it never calls save(). */
    function openForm (stored: any) {
        const profile: any = new ConfigProxy(stored, { options: { host: null, scripts: [] } })
        const form: any = new LoginScriptsSettingsComponent({ showMessageBox: async () => ({ response: 0 }) } as any, { instant: (x: string) => x } as any)
        form.options = profile.options
        form.ngOnInit()
        return form
    }

    test('a deleted script stays deleted', async () => {
        const stored: any = { options: { scripts: [{ expect: 'a', send: '1' }, { expect: 'b', send: '2' }] } }
        const form = openForm(stored)
        await form.deleteScript(form.scripts[0])
        expect(openForm(stored).scripts).toEqual([{ expect: 'b', send: '2' }])
        await form.deleteScript(form.scripts[0])
        expect(openForm(stored).scripts).toEqual([])
    })

    test('the first script is kept, with what is typed into it', () => {
        const stored: any = {}
        const form = openForm(stored)
        form.addScript()
        form.scripts[0].expect = 'login:'
        form.scripts[0].send = 'admin'
        form.addScript()
        expect(openForm(stored).scripts).toEqual([{ expect: 'login:', send: 'admin' }, { expect: '', send: '' }])
    })
})
