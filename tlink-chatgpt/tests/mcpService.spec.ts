import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// The service only needs @Injectable and two types from Angular / tlink-core
// (whose ESM builds jest doesn't load).
jest.mock('@angular/core', () => ({ Injectable: () => (target: unknown) => target, NgZone: class {} }))
jest.mock('tlink-core', () => ({
    ConfigService: class {},
    isEncryptedSecret: (value: unknown) => typeof value === 'string' && value.startsWith('tlink-safe:v1:'),
}), { virtual: true })

import { McpClient } from '../src/mcp/client'
import { McpService } from '../src/mcp/mcp.service'
import { StdioTransport } from '../src/mcp/transports'
import { McpServerConfig } from '../src/mcp/types'

const fakeServer = path.join(__dirname, 'fixtures', 'fakeMcpServer.js')
const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}
const waitFor = async (check: () => boolean, ms = 4000): Promise<boolean> => {
    for (let waited = 0; waited < ms; waited += 50) {
        if (check()) {
            return true
        }
        await new Promise(resolve => setTimeout(resolve, 50))
    }
    return check()
}

/** In-memory localStorage (start approvals live there) and the Start question's answers. */
const storage = new Map<string, string>()
;(global as any).localStorage = { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) } }
let startAnswer = 1
let questions: string[] = []
beforeEach(() => {
    storage.clear()
    startAnswer = 1
    questions = []
})

function makeService (servers: Partial<McpServerConfig>[]): McpService {
    (global as any).window ??= { addEventListener: () => null }
    const config = { store: { chatgpt: { mcp: { servers } } }, save: () => null }
    const platform = { showMessageBox: async (options: { message: string }) => { questions.push(options.message); return { response: startAnswer } } }
    return new McpService(config as any, { run: (fn: () => void) => fn() } as any, platform as any)
}

const server = (env: Record<string, string>, extra: Partial<McpServerConfig> = {}): Partial<McpServerConfig> => ({
    id: 's1',
    name: 'fake',
    enabled: true,
    transport: 'stdio',
    // An absolute node, so the test doesn't depend on the login shell's PATH.
    command: `"${process.execPath}" "${fakeServer}"`,
    env,
    autoApprove: [],
    ...extra,
})

describe('McpService', () => {
    let pidFile: string

    beforeEach(() => {
        pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-test-')), 'pids')
    })
    const pids = (): number[] => fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number) : []

    it('stops the server when listing its tools fails after the handshake', async () => {
        const service = makeService([server({ FAKE_MCP_PID_FILE: pidFile, FAKE_MCP_LIST_ERROR: '1', PATH: process.env.PATH ?? '' })])
        const status = await service.connect('s1')
        expect(status).toMatchObject({ state: 'error', error: expect.stringContaining('Missing API token') })
        expect(pids()).toHaveLength(1)
        expect(await waitFor(() => !alive(pids()[0]))).toBe(true)
    })

    it('runs one server process when Reconnect and an agent run overlap', async () => {
        const service = makeService([server({ FAKE_MCP_PID_FILE: pidFile, PATH: process.env.PATH ?? '' })])
        await service.connect('s1')
        // Reconnect waits for the old process to close; prepare() lands meanwhile.
        const reconnect = service.connect('s1', true)
        await new Promise(resolve => setTimeout(resolve, 20))
        await Promise.all([reconnect, service.prepare()])
        expect(service.statusOf('s1').state).toBe('connected')
        await waitFor(() => pids().filter(alive).length === 1)
        expect(pids().filter(alive)).toHaveLength(1)
        await service.disconnect('s1')
        expect(await waitFor(() => pids().filter(alive).length === 0)).toBe(true)
    })

    it('clears "Always allow" when the server\'s command changes, not when it is renamed', () => {
        const service = makeService([server({}, { autoApprove: ['run'] })])
        service.updateServer({ ...service.getServers()[0], name: 'renamed' })
        expect(service.getServers()[0]).toMatchObject({ name: 'renamed', autoApprove: ['run'] })
        service.updateServer({ ...service.getServers()[0], command: 'npx other-server' })
        expect(service.getServers()[0].autoApprove).toEqual([])
    })

    it('asks before starting a command this computer has not allowed; "Don\'t start" starts nothing', async () => {
        startAnswer = 0
        const service = makeService([server({ FAKE_MCP_PID_FILE: pidFile, PATH: process.env.PATH ?? '' })])
        const status = await service.connect('s1')
        expect(questions).toEqual(['Start the MCP server "fake"?'])
        expect(status).toMatchObject({ state: 'error', error: expect.stringContaining('Not started') })
        expect(pids()).toHaveLength(0)
    })

    it('asks once: an allowed command starts without asking again, until its command or environment changes', async () => {
        const service = makeService([server({ FAKE_MCP_PID_FILE: pidFile, PATH: process.env.PATH ?? '' })])
        await service.connect('s1')
        await service.connect('s1', true)
        expect(questions).toHaveLength(1)
        expect(service.statusOf('s1').state).toBe('connected')
        await service.disconnect('s1')
        service.updateServer({ ...service.getServers()[0], env: { ...service.getServers()[0].env, EXTRA: '1' } })
        await service.connect('s1')
        expect(questions).toHaveLength(2)
        await service.disconnect('s1')
    })

    it('a command typed or tested in Settings (approveCommand) starts without a question', async () => {
        const service = makeService([server({ FAKE_MCP_PID_FILE: pidFile, PATH: process.env.PATH ?? '' })])
        service.updateServer(service.getServers()[0], { approveCommand: true })
        await service.connect('s1')
        expect(questions).toHaveLength(0)
        expect(service.statusOf('s1').state).toBe('connected')
        await service.disconnect('s1')
    })

    it('a ready-made server added from Settings (addServers approveCommand) starts without a question; an import still asks', async () => {
        const service = makeService([])
        service.addServers([server({ FAKE_MCP_PID_FILE: pidFile, PATH: process.env.PATH ?? '' }) as McpServerConfig], { approveCommand: true })
        await service.connect('s1')
        expect(questions).toHaveLength(0)
        expect(service.statusOf('s1').state).toBe('connected')
        await service.disconnect('s1')

        startAnswer = 0
        service.addServers([server({ FAKE_MCP_PID_FILE: pidFile, PATH: process.env.PATH ?? '', IMPORTED: '1' }, { id: 's2', name: 'imported' }) as McpServerConfig])
        expect((await service.connect('s2')).state).toBe('error')
        expect(questions).toEqual(['Start the MCP server "imported"?'])
    })

    it('a server that exits while starting shows why (its output), not just "Disconnected"', async () => {
        const service = makeService([server({}, { command: `"${process.execPath}" -e "console.error('zsh:1: command not found: npx'); process.exit(127)"` })])
        service.updateServer(service.getServers()[0], { approveCommand: true })
        const status = await service.connect('s1')
        expect(status.state).toBe('error')
        expect(status.error).toContain('exited with code 127')
        expect(status.error).toContain('command not found: npx')
        expect(status.error).not.toMatch(/^Disconnected/)
    })

    it('a connected server that exits later says so, with its last output', async () => {
        const service = makeService([server({ FAKE_MCP_PID_FILE: pidFile, PATH: process.env.PATH ?? '' })])
        service.updateServer(service.getServers()[0], { approveCommand: true })
        await service.connect('s1')
        process.kill(pids()[0], 'SIGKILL')
        expect(await waitFor(() => service.statusOf('s1').state === 'error')).toBe(true)
        expect(service.statusOf('s1').error).toMatch(/^Disconnected \(/)
    })

    it('offers the model only a server\'s offered tools, and counts them', async () => {
        const service = makeService([server({ FAKE_MCP_PID_FILE: pidFile, PATH: process.env.PATH ?? '' }, { offeredTools: ['echo', 'slow'] })])
        service.updateServer(service.getServers()[0], { approveCommand: true })
        await service.connect('s1')
        expect(service.statusOf('s1').tools.map(tool => tool.name)).toEqual(['echo', 'fail', 'slow', 'pingme', 'crash'])
        expect(service.toolDefinitions().map(definition => definition.function.name)).toEqual(['mcp__fake__echo', 'mcp__fake__slow'])
        expect(service.offeredToolCount()).toBe(2)
        expect(service.resolveTool('mcp__fake__fail')).toBeNull()
        // All again (absent), and none.
        service.updateServer({ ...service.getServers()[0], offeredTools: undefined })
        expect(service.getServers()[0].offeredTools).toBeUndefined()
        expect(service.toolDefinitions()).toHaveLength(5)
        service.updateServer({ ...service.getServers()[0], offeredTools: [] })
        expect(service.toolDefinitions()).toHaveLength(0)
        expect(service.offeredToolCount()).toBe(0)
        await service.disconnect('s1')
        expect(service.offeredToolCount()).toBe(0)
    })

    it('several unapproved servers are asked about one at a time', async () => {
        let open = 0
        let most = 0
        const service = makeService([server({}, { id: 'a', name: 'a', command: 'true' }), server({}, { id: 'b', name: 'b', command: 'false' })])
        ;(service as any).platform.showMessageBox = async (options: { message: string }) => {
            open++
            most = Math.max(most, open)
            await new Promise(resolve => setTimeout(resolve, 20))
            open--
            questions.push(options.message)
            return { response: 0 }
        }
        await service.prepare()
        expect(questions.sort()).toEqual(['Start the MCP server "a"?', 'Start the MCP server "b"?'])
        expect(most).toBe(1)
    })

    it('a server with no URL or command (just added) is skipped by runs, not failed on', async () => {
        const blank = { enabled: true, env: {}, headers: {}, autoApprove: [] }
        const service = makeService([
            { ...blank, id: 'u', name: 'server', transport: 'http', url: '' },
            { ...blank, id: 'c', name: 'server-2', transport: 'stdio', command: '  ' },
        ])
        expect(service.hasEnabledServers).toBe(false)
        expect(service.allEnabledConnected).toBe(true)
        expect(await service.prepare()).toEqual([])
        expect(service.statusOf('u').state).toBe('off')
        expect(questions).toHaveLength(0)
        // Test in Settings still says what's missing.
        expect(await service.connect('u')).toMatchObject({ state: 'error', error: 'No URL set.' })
    })

    it('a set-up server still counts next to a blank one', async () => {
        const service = makeService([
            server({ FAKE_MCP_PID_FILE: pidFile, PATH: process.env.PATH ?? '' }),
            { id: 'u', name: 'server', enabled: true, transport: 'http', url: '', env: {}, headers: {}, autoApprove: [] },
        ])
        service.updateServer(service.getServers()[0], { approveCommand: true })
        expect(service.hasEnabledServers).toBe(true)
        expect(service.allEnabledConnected).toBe(false)
        expect(await service.prepare()).toEqual([])
        expect(service.statusOf('s1').state).toBe('connected')
        expect(service.allEnabledConnected).toBe(true)
        await service.disconnect('s1')
    })

    it('adds, updates and removes servers against the saved list', () => {
        const service = makeService([server({})])
        service.addServers([{ ...service.getServers()[0], id: 's2', name: 'second' }])
        expect(service.getServers().map(item => item.id)).toEqual(['s1', 's2'])
        service.removeServer('s1')
        expect(service.getServers().map(item => item.name)).toEqual(['second'])
    })

    it('keeps removed servers under Recently removed, newest first, at most 5', () => {
        const service = makeService([server({ TOKEN: 'x' }, { autoApprove: ['echo'] })])
        service.removeServer('s1')
        const [removed] = service.getRemovedServers()
        expect(removed).toMatchObject({ id: 's1', name: 'fake', env: { TOKEN: 'x' }, autoApprove: ['echo'] })
        expect(removed.removedAt).toBeGreaterThan(0)
        // A blank one (Add your own server, then Remove) has nothing to restore.
        service.addServers([{ ...service.getRemovedServers()[0], id: 'blank', name: 'blank', command: '' }])
        service.removeServer('blank')
        expect(service.getRemovedServers().map(item => item.id)).toEqual(['s1'])
        for (let n = 2; n <= 7; n++) {
            service.addServers([{ ...removed, id: `s${n}`, name: `n${n}`, command: `run ${n}` }])
            service.removeServer(`s${n}`)
        }
        expect(service.getRemovedServers().map(item => item.id)).toEqual(['s7', 's6', 's5', 's4', 's3'])
        // Removing the same server again (same command, new id) replaces its older entry.
        service.addServers([{ ...removed, id: 'again', name: 'n7', command: 'run 7' }])
        service.removeServer('again')
        expect(service.getRemovedServers().map(item => item.id)).toEqual(['again', 's6', 's5', 's4', 's3'])
    })

    it('restores from Recently removed at the end of the list, once', () => {
        const service = makeService([server({}), server({}, { id: 's2', name: 'second', command: 'run second', autoApprove: ['a'] })])
        service.removeServer('s2')
        expect(service.getServers().map(item => item.id)).toEqual(['s1'])
        const restored = service.restoreRemovedServer('s2')
        expect(restored).toMatchObject({ id: 's2', name: 'second', autoApprove: ['a'] })
        expect(service.getServers().map(item => item.id)).toEqual(['s1', 's2'])
        expect(service.getRemovedServers()).toEqual([])
        expect(service.restoreRemovedServer('s2')).toBeUndefined()
        expect(service.getServers()).toHaveLength(2)
        // Saved without the removedAt it had while removed.
        expect(Object.keys(service.getServers()[1])).not.toContain('removedAt')
    })

    it('doesn\'t restore a copy of a server that runs the same command as one in the list', () => {
        const service = makeService([server({}, { id: 's2', name: 'juniper', command: 'python jmcp.py -f devices.json' })])
        service.removeServer('s2')
        service.addServers([{ ...service.getRemovedServers()[0], id: 'again', name: 'juniper', autoApprove: [] }])
        const kept = service.restoreRemovedServer('s2')
        expect(kept?.id).toBe('again')
        expect(service.getServers().map(item => item.id)).toEqual(['again'])
        expect(service.getRemovedServers()).toEqual([])
    })

    it('forgets a removed server for good, and Undo takes it off the list', () => {
        const service = makeService([server({}), server({}, { id: 's2', name: 'second', command: 'run second' })])
        service.removeServer('s1')
        service.removeServer('s2')
        service.forgetRemovedServer('s1')
        expect(service.getRemovedServers().map(item => item.id)).toEqual(['s2'])
        service.restoreServer(service.getRemovedServers()[0], 0)
        expect(service.getRemovedServers()).toEqual([])
        expect(service.getServers().map(item => item.id)).toEqual(['s2'])
    })

    it('reads a saved Recently removed list defensively', () => {
        const service = makeService([])
        ;(service as any).config.store.chatgpt.mcp.removedServers = [
            null, 'junk', { name: '' },
            { id: 'old', name: 'old', command: 'a', removedAt: 100 },
            { id: 'new', name: 'new', command: 'b', removedAt: 200 },
            { id: 'old', name: 'old twice', command: 'a', removedAt: 50 },
            { id: 'when', name: 'no time', command: 'c', removedAt: 'soon' },
        ]
        expect(service.getRemovedServers().map(item => [item.id, item.removedAt])).toEqual([['new', 200], ['old', 100], ['when', 0]])
    })

    it('puts a removed server back where it was, as it was (Undo)', () => {
        const service = makeService([server({}), server({}, { id: 's2', name: 'second' }), server({}, { id: 's3', name: 'third' })])
        const removed = { ...service.getServers()[1], autoApprove: ['echo'], offeredTools: ['echo'] }
        service.updateServer(removed)
        service.removeServer('s2')
        expect(service.getServers().map(item => item.id)).toEqual(['s1', 's3'])
        service.restoreServer(removed, 1)
        expect(service.getServers().map(item => item.id)).toEqual(['s1', 's2', 's3'])
        expect(service.getServers()[1]).toMatchObject({ name: 'second', autoApprove: ['echo'], offeredTools: ['echo'] })
        // A list that shrank meanwhile: it goes at the end, never twice.
        service.removeServer('s2')
        service.removeServer('s3')
        service.restoreServer(removed, 5)
        service.restoreServer(removed, 5)
        expect(service.getServers().map(item => item.id)).toEqual(['s1', 's2'])
    })
})

describe('McpClient: initialize is never cancelled', () => {
    it('stops waiting on timeout without sending notifications/cancelled', async () => {
        const transport = new StdioTransport({ command: `"${process.execPath}" "${fakeServer}"`, env: { FAKE_MCP_SILENT_INIT: '1' }, path: process.env.PATH })
        const sent: string[] = []
        const send = transport.send.bind(transport)
        transport.send = async message => {
            sent.push('method' in message ? message.method : 'response')
            return send(message)
        }
        await expect(new McpClient(transport).connect(300)).rejects.toThrow(/No answer to initialize/)
        expect(sent).toEqual(['initialize'])
    })
})

describe('resolveLoginPath', () => {
    it('gives up after 5 s on a shell whose startup waits for input, with the app\'s PATH', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-shell-'))
        const shell = path.join(dir, 'slowshell')
        fs.writeFileSync(shell, '#!/bin/sh\nread line\nsleep 30\n', { mode: 0o755 })
        const saved = process.env.SHELL
        process.env.SHELL = shell
        try {
            const started = Date.now()
            let resolved = ''
            await jest.isolateModulesAsync(async () => {
                const { resolveLoginPath } = await import('../src/mcp/transports')
                resolved = await resolveLoginPath()
            })
            expect(resolved).toBe(process.env.PATH ?? '')
            expect(Date.now() - started).toBeLessThan(7000)
        } finally {
            process.env.SHELL = saved
        }
    }, 10_000)

    it('a shell that can\'t start: the app\'s PATH, and no process group is signalled', async () => {
        // The old code ran process.kill(-0): SIGKILL to this whole process group. Mocked, so it can't.
        const kill = jest.spyOn(process, 'kill').mockImplementation(() => true)
        const saved = process.env.SHELL
        process.env.SHELL = path.join(os.tmpdir(), 'no-such-shell-for-tlink-test')
        try {
            let resolved = ''
            await jest.isolateModulesAsync(async () => {
                const { resolveLoginPath } = await import('../src/mcp/transports')
                resolved = await resolveLoginPath()
            })
            expect(resolved).toBe(process.env.PATH ?? '')
            expect(kill).not.toHaveBeenCalled()
        } finally {
            process.env.SHELL = saved
            kill.mockRestore()
        }
    })

    it('Windows: the PATH from its settings first, then the app\'s own folders it lacks, each once', async () => {
        const { mergeWindowsPath } = await import('../src/mcp/transports')
        expect(mergeWindowsPath(
            'C:\\Windows\\system32;C:\\Program Files\\nodejs\\;C:\\Users\\a\\.local\\bin',
            'C:\\WINDOWS\\System32;C:\\Program Files\\nodejs;D:\\app\\resources\\uv;;',
        )).toBe('C:\\Windows\\system32;C:\\Program Files\\nodejs\\;C:\\Users\\a\\.local\\bin;D:\\app\\resources\\uv')
        expect(mergeWindowsPath('', 'C:\\x')).toBe('C:\\x')
    })

    it('remembers the last refused login until a later call to that device works', () => {
        const service = makeService([server({})])
        expect(service.lastLoginFailure('s1')).toBeUndefined()
        service.noteLoginFailure('s1', 'r1')
        expect(service.lastLoginFailure('s1')?.device).toBe('r1')
        service.noteLoginSuccess('s1', 'r2')
        expect(service.lastLoginFailure('s1')?.device).toBe('r1')
        service.noteLoginSuccess('s1', 'r1')
        expect(service.lastLoginFailure('s1')).toBeUndefined()
    })
})
