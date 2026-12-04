import * as http from 'http'
import { AddressInfo } from 'net'
import * as path from 'path'

import { McpClient } from '../src/mcp/client'
import { HttpTransport, StdioTransport } from '../src/mcp/transports'

const fakeServer = path.join(__dirname, 'fixtures', 'fakeMcpServer.js')

describe('McpClient over stdio', () => {
    let transport: StdioTransport
    let client: McpClient

    beforeEach(async () => {
        transport = new StdioTransport({ command: `node "${fakeServer}"`, env: {}, path: process.env.PATH })
        client = new McpClient(transport)
        await client.connect(10_000)
    })

    afterEach(async () => {
        await client.close()
    })

    it('does the handshake and lists tools across pages, skipping stdout noise', async () => {
        expect(client.serverName).toBe('fake 0.1')
        expect(client.protocolVersion).toBe('2025-06-18')
        const tools = await client.listTools()
        expect(tools.map(tool => tool.name)).toEqual(['echo', 'fail', 'slow', 'pingme', 'crash'])
        expect(transport.diagnostics()).toContain('fake MCP server starting')
    })

    it('calls tools and passes on tool errors as results', async () => {
        expect(await client.callTool('echo', { text: 'hi' })).toEqual({ content: [{ type: 'text', text: 'echo: hi' }] })
        expect(await client.callTool('fail', {})).toMatchObject({ isError: true })
        await expect(client.callTool('nope', {})).rejects.toThrow('Unknown tool: nope')
    })

    it('answers a ping the server sends mid-call', async () => {
        expect(await client.callTool('pingme', {})).toEqual({ content: [{ type: 'text', text: 'pong received' }] })
    })

    it('cancels a call on the server when asked to stop', async () => {
        let stop = false
        setTimeout(() => { stop = true }, 300)
        await expect(client.callTool('slow', {}, { shouldCancel: () => stop })).rejects.toThrow('Stopped.')
        for (let i = 0; i < 20 && !transport.diagnostics().includes('cancelled'); i++) {
            await new Promise(resolve => setTimeout(resolve, 50))
        }
        expect(transport.diagnostics()).toMatch(/cancelled \d+: Stopped by the user/)
    })

    it('times out a call that never answers', async () => {
        await expect(client.callTool('slow', {}, { timeoutMs: 300 })).rejects.toThrow(/No answer to tools\/call within 0 s/)
    })

    it('fails pending calls with the server output when the server exits', async () => {
        await expect(client.callTool('crash', {})).rejects.toThrow(/connection ended \(exited with code 3\)[\s\S]*boom: something broke/)
        expect(client.closed).toBe(true)
        await expect(client.callTool('echo', { text: 'x' })).rejects.toThrow(/connection ended/)
    })
})

describe('McpClient over stdio: a command that cannot start', () => {
    it('reports the shell error', async () => {
        const client = new McpClient(new StdioTransport({ command: 'definitely-not-an-mcp-server-xyz', env: {}, path: process.env.PATH }))
        await expect(client.connect(5_000)).rejects.toThrow(/exited with code 127[\s\S]*not found/)
    })
})

describe('McpClient over Streamable HTTP', () => {
    let server: http.Server
    let url: string
    const seen: { method: string, rpc?: string, session?: string, version?: string, auth?: string }[] = []

    beforeAll(async () => {
        server = http.createServer((request, response) => {
            let body = ''
            request.on('data', chunk => { body += chunk })
            request.on('end', () => {
                const message = body ? JSON.parse(body) : null
                seen.push({
                    method: request.method ?? '',
                    rpc: message?.method,
                    session: request.headers['mcp-session-id'] as string | undefined,
                    version: request.headers['mcp-protocol-version'] as string | undefined,
                    auth: request.headers.authorization,
                })
                if (request.method === 'DELETE') {
                    response.writeHead(200).end()
                    return
                }
                // /expire: the server "restarted" and forgot every session.
                if (request.url === '/expire' && request.headers['mcp-session-id'] && message.method !== 'initialize') {
                    response.writeHead(message.id === undefined ? 202 : 404).end(message.id === undefined ? '' : 'Session not found')
                    return
                }
                if (message.method === 'initialize') {
                    response.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'session-42' })
                    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'http-fake' } } }))
                } else if (message.id === undefined) {
                    response.writeHead(202).end()
                } else if (message.method === 'tools/list') {
                    // Answered as an event stream, split across writes, with a comment line.
                    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
                    const payload = JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'search', inputSchema: { type: 'object' } }] } })
                    response.write(': keep-alive\n\n')
                    response.write(`event: message\ndata: ${payload.slice(0, 20)}`)
                    setTimeout(() => response.end(`${payload.slice(20)}\n\n`), 20)
                } else if (message.method === 'tools/call') {
                    response.writeHead(200, { 'Content-Type': 'application/json' })
                    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: `found ${message.params.arguments.q}` }] } }))
                } else {
                    response.writeHead(400).end('bad request')
                }
            })
        })
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
    })

    afterAll(() => new Promise<void>(resolve => {
        server.closeAllConnections()
        server.close(() => resolve())
    }))

    it('keeps the session, sends the protocol version and headers, and reads JSON and event-stream replies', async () => {
        const client = new McpClient(new HttpTransport({ url, headers: { Authorization: 'Bearer t0ken' } }))
        await client.connect(5_000)
        expect(client.serverName).toBe('http-fake')
        expect((await client.listTools()).map(tool => tool.name)).toEqual(['search'])
        expect(await client.callTool('search', { q: 'mcp' })).toEqual({ content: [{ type: 'text', text: 'found mcp' }] })
        await client.close()

        expect(seen.map(entry => entry.rpc ?? entry.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'DELETE'])
        expect(seen[0]).toMatchObject({ session: undefined, version: undefined, auth: 'Bearer t0ken' })
        for (const entry of seen.slice(1)) {
            expect(entry).toMatchObject({ session: 'session-42', version: '2025-06-18', auth: 'Bearer t0ken' })
        }
    })

    it('ends the connection when the server no longer knows the session (404), so the next use starts over', async () => {
        const client = new McpClient(new HttpTransport({ url: url.replace('/mcp', '/expire'), headers: {} }))
        await client.connect(5_000)
        await expect(client.callTool('search', { q: 'x' })).rejects.toThrow('HTTP 404: Session not found')
        expect(client.closed).toBe(true)
    })

    it('ends the connection when the server is unreachable', async () => {
        const client = new McpClient(new HttpTransport({ url: 'http://127.0.0.1:1/mcp', headers: {} }))
        await expect(client.connect(5_000)).rejects.toThrow(/ECONNREFUSED/)
        expect(client.closed).toBe(true)
    })

    it('reports HTTP errors', async () => {
        const client = new McpClient(new HttpTransport({ url: url.replace('/mcp', '/nothing'), headers: {} }))
        await client.connect(5_000)
        await expect(client.request('unknown/method', {}, { timeoutMs: 2000 })).rejects.toThrow('HTTP 400: bad request')
        await client.close()
    })
})
