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

function makeService (servers: Partial<McpServerConfig>[]): McpService {
    (global as any).window ??= { addEventListener: () => null }
    const config = { store: { chatgpt: { mcp: { servers } } }, save: () => null }
    return new McpService(config as any, { run: (fn: () => void) => fn() } as any)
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

    it('adds, updates and removes servers against the saved list', () => {
        const service = makeService([server({})])
        service.addServers([{ ...service.getServers()[0], id: 's2', name: 'second' }])
        expect(service.getServers().map(item => item.id)).toEqual(['s1', 's2'])
        service.removeServer('s1')
        expect(service.getServers().map(item => item.name)).toEqual(['second'])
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
})
