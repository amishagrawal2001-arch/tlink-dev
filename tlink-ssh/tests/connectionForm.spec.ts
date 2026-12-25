import { connectionMode, connectionProblem, connectionSettings, keepaliveSeconds } from '../src/connectionForm'
import type { SSHProfileOptions } from '../src/api/interfaces'

const options = (changes: Partial<SSHProfileOptions> = {}): SSHProfileOptions => ({ host: 'lab-spine-1', port: 22, user: 'admin', input: {} as any, ...changes })

describe('connection settings of the profile form', () => {
    test('only the picked way to connect is used, whatever the other fields hold', () => {
        const form = options({ jumpHost: 'ssh:jump', socksProxyHost: 'proxy', socksProxyPort: 1080, httpProxyHost: 'web', proxyCommand: 'nc' })
        expect(connectionSettings(form, 'direct')).toMatchObject({ jumpHost: undefined, socksProxyHost: undefined, socksProxyPort: undefined, httpProxyHost: undefined, proxyCommand: undefined })
        expect(connectionSettings(form, 'socksProxy')).toMatchObject({ jumpHost: undefined, socksProxyHost: 'proxy', socksProxyPort: 1080, httpProxyHost: undefined, proxyCommand: undefined })
        expect(connectionSettings(form, 'jumpHost')).toMatchObject({ jumpHost: 'ssh:jump', socksProxyHost: undefined })
    })

    test('spaces around names go, emptied numbers fall back to the default', () => {
        const form = options({ host: ' lab-spine-1 ', user: ' admin ', port: null as any, keepaliveInterval: null as any })
        const settings = connectionSettings(form, 'direct')
        expect(settings).toMatchObject({ host: 'lab-spine-1', user: 'admin', port: undefined, keepaliveInterval: undefined })
        expect('port' in settings).toBe(true)
    })

    test('an empty user name stays empty: it means "ask every time", not the default user', () => {
        expect(connectionSettings(options({ user: ' ' }), 'direct').user).toBe('')
    })

    test('the mode of a saved profile', () => {
        expect(connectionMode(options())).toBe('direct')
        expect(connectionMode(options({ jumpHost: 'ssh:jump' }))).toBe('jumpHost')
        expect(connectionMode(options({ httpProxyHost: 'web' }))).toBe('httpProxy')
    })
})

describe('connectionProblem', () => {
    const problem = (changes: Partial<SSHProfileOptions>, mode: Parameters<typeof connectionSettings>[1] = 'direct') => connectionProblem(connectionSettings(options(changes), mode), mode)

    test('settings that work', () => {
        expect(problem({})).toBeNull()
        expect(problem({ port: null as any })).toBeNull()
        expect(problem({ jumpHost: 'ssh:jump' }, 'jumpHost')).toBeNull()
        expect(problem({ host: '', proxyCommand: 'nc lab-spine-1 22' }, 'proxyCommand')).toBeNull()
        expect(problem({ keepaliveInterval: 0 })).toBeNull()
    })

    test('a proxy or jump host that is missing is not a direct connection', () => {
        expect(problem({}, 'jumpHost')).toMatch(/jump host/)
        expect(problem({ socksProxyHost: ' ' }, 'socksProxy')).toMatch(/proxy host/)
        expect(problem({}, 'httpProxy')).toMatch(/proxy host/)
        expect(problem({}, 'proxyCommand')).toMatch(/proxy command/)
    })

    test('no host, impossible numbers', () => {
        expect(problem({ host: ' ' })).toMatch(/host/)
        for (const port of [0, -1, 65536, 22.5]) {
            expect(problem({ port })).toMatch(/1 to 65535/)
        }
        expect(problem({ socksProxyHost: 'proxy', socksProxyPort: 70000 }, 'socksProxy')).toMatch(/1 to 65535/)
        expect(problem({ readyTimeout: -5 })).toMatch(/negative/)
    })
})

test('keepaliveSeconds: 0 is off, short intervals are not', () => {
    expect(keepaliveSeconds(0)).toBeUndefined()
    expect(keepaliveSeconds(400)).toBe(1)
    expect(keepaliveSeconds(5000)).toBe(5)
    expect(keepaliveSeconds(null)).toBe(5)
})
