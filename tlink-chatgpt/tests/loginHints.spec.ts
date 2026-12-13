import {
    buildMcpLoginHint,
    findMcpLoginFailures,
    isJunosMcpServer,
    junosAddKeyCommands,
    junosDevicesFile,
    junosTypedLines,
    readJunosDeviceLogin,
    splitShellWords,
} from '../src/mcp/loginHints'
import { addTrailHint, AgentTrail, normalizeAgentTrail } from '../src/utils/agentProgress'

// Public keys built at run time (no key-shaped literals in the repo).
const keyBody = (seed: string): string => Buffer.from(seed.repeat(40)).toString('base64')
const ED25519 = `ssh-ed25519 ${keyBody('e')} me@laptop`
const RSA = `ssh-rsa ${keyBody('r')}`
const ECDSA = `ecdsa-sha2-nistp256 ${keyBody('c')} "quoted" comment`

const HOME = '/Users/me'
const COMMAND = '/Users/me/mcp/junos-mcp-server/.venv/bin/python /Users/me/mcp/junos-config/jmcp_readonly.py -f /Users/me/mcp/junos-config/devices.json -t stdio'

describe('findMcpLoginFailures', () => {
    it('a single call junos-mcp-server could not log in for', () => {
        const output = 'Connection error to san-q5240-05: ConnectAuthError(san-q5240-05)'
        expect(findMcpLoginFailures(output, false, { router_name: 'san-q5240-05' })).toEqual([{ device: 'san-q5240-05' }])
    })

    it('names the router from the call, not the address in the error', () => {
        expect(findMcpLoginFailures('Connection error to r1: ConnectAuthError(10.0.0.1)', false, { router_name: 'r1' })).toEqual([{ device: 'r1' }])
        expect(findMcpLoginFailures('ConnectAuthError(10.0.0.1)', false)).toEqual([{ device: '10.0.0.1' }])
    })

    it('a batch: only the routers whose login was refused', () => {
        const output = JSON.stringify({
            summary: { total_routers: 3, successful: 1, failed: 2 },
            results: [
                { router_name: 'r1', status: 'failed', output: 'Connection error to r1: ConnectAuthError(r1)' },
                { router_name: 'r2', status: 'success', output: 'Hostname: r2' },
                { router_name: 'r3', status: 'failed', output: 'Connection error to r3: ConnectTimeoutError(r3)' },
            ],
        }, null, 2)
        expect(findMcpLoginFailures(output, false, { router_names: ['r1', 'r2', 'r3'] })).toEqual([{ device: 'r1' }])
    })

    it('ignores device output that mentions authentication', () => {
        const log = 'Dec  8 22:10:01 r1 sshd[123]: Authentication failed for user admin\nPermission denied (publickey,password)'
        expect(findMcpLoginFailures(log, false, { router_name: 'r1' })).toEqual([])
        expect(findMcpLoginFailures('Hostname: r1\nModel: qfx5240', false, { router_name: 'r1' })).toEqual([])
        expect(findMcpLoginFailures('Connection error to r1: ConnectTimeoutError(r1)', false, { router_name: 'r1' })).toEqual([])
    })

    it('other servers: their wording, when they flag an error', () => {
        expect(findMcpLoginFailures('SSH error: Authentication failed.', true, { device: 'leaf1' })).toEqual([{ device: 'leaf1' }])
        expect(findMcpLoginFailures('paramiko.ssh_exception.AuthenticationException', true)).toEqual([{ device: '' }])
    })
})

describe('isJunosMcpServer', () => {
    it.each([
        [{ transport: 'stdio', command: COMMAND }, '', true],
        [{ transport: 'stdio', command: 'python jmcp.py -f devices.json -t stdio' }, '', true],
        [{ transport: 'http', command: '' }, 'jmcp-server 1.1.0', true],
        [{ transport: 'stdio', command: 'npx -y @modelcontextprotocol/server-filesystem ~' }, 'filesystem', false],
        [{ transport: 'http', command: '' }, '', false],
    ])('%p %p → %p', (server, name, expected) => {
        expect(isJunosMcpServer(server, name)).toBe(expected)
    })
})

describe('splitShellWords', () => {
    it('quotes, escapes and separators', () => {
        expect(splitShellWords('cd "/my dir" && python jmcp.py -f \'a b.json\' -t stdio'))
            .toEqual(['cd', '/my dir', '&&', 'python', 'jmcp.py', '-f', 'a b.json', '-t', 'stdio'])
        expect(splitShellWords('a\\ b;c|d')).toEqual(['a b', ';', 'c', '|', 'd'])
    })
})

describe('junosDevicesFile', () => {
    it.each([
        [COMMAND, '/Users/me/mcp/junos-config/devices.json'],
        ['python jmcp.py -t stdio', '/Users/me/devices.json'],
        ['cd ~/mcp/junos-mcp-server && .venv/bin/python jmcp.py -f devices.json -t stdio', '/Users/me/mcp/junos-mcp-server/devices.json'],
        ['python ~/jmcp.py --device-mapping=~/lab/devices.json', '/Users/me/lab/devices.json'],
        ['python jmcp.py --device-mapping lab.json', '/Users/me/lab.json'],
    ])('%p → %p', (command, file) => {
        expect(junosDevicesFile(command, HOME)).toBe(file)
    })
})

describe('junosAddKeyCommands', () => {
    it('root: root-authentication, key type and body only', () => {
        const [type, body] = ED25519.split(' ')
        expect(junosAddKeyCommands('root', ED25519)).toEqual([
            'configure',
            `set system root-authentication ssh-ed25519 "${type} ${body}"`,
            'commit and-quit',
        ])
    })

    it('another user, and the Junos statement for each key type', () => {
        expect(junosAddKeyCommands('admin', RSA)?.[1]).toBe(`set system login user admin authentication ssh-rsa "${RSA}"`)
        const line = junosAddKeyCommands('ops.team', ECDSA)?.[1] ?? ''
        expect(line.startsWith('set system login user ops.team authentication ssh-ecdsa "ecdsa-sha2-nistp256 ')).toBe(true)
        expect(line).not.toContain('quoted')
    })

    it.each([
        ['a user name that could inject', 'admin; delete', ED25519],
        ['an empty user', '', ED25519],
        ['not a public key', 'root', '-----BEGIN OPENSSH PRIVATE KEY-----'],
        ['an unknown key type', 'root', `ssh-dss ${keyBody('d')}`],
        ['a body with quotes', 'root', 'ssh-ed25519 abc"def'],
    ])('refuses %s', (_label, user, key) => {
        expect(junosAddKeyCommands(user, key)).toBeNull()
    })
})

describe('junosTypedLines', () => {
    const commands = ['configure', 'set system root-authentication ssh-ed25519 "ssh-ed25519 AAAA"', 'commit and-quit']

    it('at the Junos CLI: line by line', () => {
        expect(junosTypedLines(commands, false)).toEqual(commands)
    })

    it('at the shell root lands in: one cli -c', () => {
        expect(junosTypedLines(commands, true)).toEqual([
            'cli -c \'configure; set system root-authentication ssh-ed25519 "ssh-ed25519 AAAA"; commit and-quit\'',
        ])
    })

    it('never wraps a line with a single quote', () => {
        expect(junosTypedLines(['configure', 'set x \'y\''], true)).toEqual(['configure', 'set x \'y\''])
    })
})

describe('readJunosDeviceLogin', () => {
    const devices = {
        'san-q5240-05': { ip: 'san-q5240-05', port: 830, username: 'root', auth: { type: 'ssh_key', private_key_path: '/Users/me/.ssh/id_ed25519' } },
        'core-1': { ip: '10.0.0.1', port: 830, username: 'admin', auth: { type: 'ssh_key', private_key_path: '~/.ssh/lab' } },
        'old-1': { ip: '10.0.0.2', port: 22, username: 'ops', auth: { type: 'password', password: 'x' } },
    }
    const files: Record<string, string> = {
        '/Users/me/mcp/junos-config/devices.json': JSON.stringify(devices),
        '/Users/me/.ssh/id_ed25519.pub': ED25519,
    }
    const read = (file: string): string => {
        if (!(file in files)) {
            throw new Error(`ENOENT ${file}`)
        }
        return files[file]
    }

    it('by name: user, key and the commands', () => {
        const login = readJunosDeviceLogin(COMMAND, 'san-q5240-05', { readFile: read, home: HOME })
        expect(login).toEqual(expect.objectContaining({ name: 'san-q5240-05', host: 'san-q5240-05', user: 'root', auth: 'ssh_key', keyPath: '/Users/me/.ssh/id_ed25519' }))
        expect(login?.commands?.[1]).toContain('set system root-authentication ssh-ed25519')
    })

    it('by address; a key without its .pub has no commands', () => {
        const login = readJunosDeviceLogin(COMMAND, '10.0.0.1', { readFile: read, home: HOME })
        expect(login).toEqual(expect.objectContaining({ name: 'core-1', user: 'admin', keyPath: '/Users/me/.ssh/lab' }))
        expect(login?.commands).toBeUndefined()
    })

    it('password login; unknown device; unreadable file', () => {
        expect(readJunosDeviceLogin(COMMAND, 'old-1', { readFile: read, home: HOME })).toEqual(expect.objectContaining({ auth: 'password', user: 'ops' }))
        expect(readJunosDeviceLogin(COMMAND, 'nope', { readFile: read, home: HOME })).toBeNull()
        expect(readJunosDeviceLogin('python jmcp.py -f /missing.json', 'old-1', { readFile: read, home: HOME })).toBeNull()
    })
})

describe('buildMcpLoginHint', () => {
    const login = {
        devicesFile: '/Users/me/mcp/junos-config/devices.json',
        name: 'san-q5240-05',
        host: 'san-q5240-05',
        user: 'root',
        auth: 'ssh_key' as const,
        keyPath: '/Users/me/.ssh/id_ed25519',
        commands: ['configure', 'set system root-authentication ssh-ed25519 "k"', 'commit and-quit'],
    }

    it('Juniper with a key: says whose login, with which key, and carries the commands', () => {
        const { hint, modelNote } = buildMcpLoginHint({ server: 'juniper', failure: { device: 'san-q5240-05' }, junos: true, login, home: HOME })
        expect(hint).toEqual(expect.objectContaining({ kind: 'mcp-login', server: 'juniper', device: 'san-q5240-05', host: 'san-q5240-05', commands: login.commands }))
        expect(hint.text).toContain('refused the "juniper" MCP server\'s login')
        expect(hint.text).toContain('not through your terminal')
        expect(hint.text).toContain('root with the SSH key ~/.ssh/id_ed25519')
        expect(modelNote).toContain('separately from the user\'s terminal sessions')
        expect(modelNote).toContain('A card under your answer')
        // A password typed in the chat: where it belongs, and no retrying with it.
        expect(hint.text).toContain('not through your terminal or this chat')
        expect(modelNote).toContain('belongs in the server\'s own settings (Settings → MCP)')
        expect(modelNote).toContain('don\'t call the tool again for it')
    })

    it('Juniper with a key but no .pub: no commands, and says why', () => {
        const { hint, modelNote } = buildMcpLoginHint({ server: 'juniper', failure: { device: 'r1' }, junos: true, login: { ...login, commands: undefined }, home: HOME })
        expect(hint.commands).toBeUndefined()
        expect(hint.text).toContain('~/.ssh/id_ed25519.pub wasn\'t found')
        expect(modelNote).not.toContain('A card under your answer')
    })

    it('Juniper with a password', () => {
        const { hint } = buildMcpLoginHint({ server: 'juniper', failure: { device: 'old-1' }, junos: true, login: { ...login, auth: 'password', keyPath: undefined, commands: undefined, user: 'ops' }, home: HOME })
        expect(hint.text).toContain('ops with the password in ~/mcp/junos-config/devices.json')
    })

    it('another server: points at its own configuration', () => {
        const { hint, modelNote } = buildMcpLoginHint({ server: 'netbox', failure: { device: '' }, junos: false, login: null, home: HOME })
        expect(hint.device).toBe('A device')
        expect(hint.text).toContain('credentials from its own configuration')
        expect(hint.commands).toBeUndefined()
        expect(modelNote).toContain('without guessing at other causes.')
    })
})

describe('trail hints', () => {
    const hint = { kind: 'mcp-login' as const, server: 'juniper', device: 'r1', text: 'r1 refused…', commands: ['configure'] }

    it('survive a save and reload; bad ones are dropped', () => {
        const trail = normalizeAgentTrail({ plan: [], steps: [], hints: [hint, { kind: 'other', server: 's', device: 'd', text: 't' }, { kind: 'mcp-login', server: 's' }] })
        expect(trail?.hints).toEqual([hint])
    })

    it('a trail with only a hint is kept', () => {
        expect(normalizeAgentTrail({ plan: [], steps: [], hints: [hint] })).toEqual({ plan: [], steps: [], hints: [hint] })
    })

    it('the same server and device replaces the earlier hint', () => {
        const trail: AgentTrail = { plan: [], steps: [] }
        addTrailHint(trail, hint)
        addTrailHint(trail, { ...hint, text: 'newer' })
        addTrailHint(trail, { ...hint, device: 'r2' })
        expect(trail.hints?.map(item => `${item.device}:${item.text}`)).toEqual(['r1:newer', 'r2:r1 refused…'])
    })
})
