// A small MCP server over stdio for the client tests: newline-delimited JSON-RPC.
// Tools: echo, fail (isError), slow (never answers; reports cancellation on stderr),
// pingme (pings the client first), crash (exits with a message on stderr).
// Test switches (environment): FAKE_MCP_PID_FILE appends this process's pid
// to a file; FAKE_MCP_LIST_ERROR makes tools/list fail; FAKE_MCP_SILENT_INIT
// never answers initialize.
const fs = require('fs')
const readline = require('readline')

if (process.env.FAKE_MCP_PID_FILE) {
    fs.appendFileSync(process.env.FAKE_MCP_PID_FILE, `${process.pid}\n`)
}

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`)
// Servers sometimes log to stdout; the client must skip non-JSON lines.
process.stdout.write('fake MCP server starting\n')

const waitingForPing = new Map()
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
    if (!line.trim()) {
        return
    }
    const message = JSON.parse(line)
    if (message.id !== undefined && waitingForPing.has(message.id)) {
        const callId = waitingForPing.get(message.id)
        waitingForPing.delete(message.id)
        send({ jsonrpc: '2.0', id: callId, result: { content: [{ type: 'text', text: 'pong received' }] } })
        return
    }
    switch (message.method) {
        case 'initialize':
            if (process.env.FAKE_MCP_SILENT_INIT) {
                break
            }
            send({
                jsonrpc: '2.0',
                id: message.id,
                result: {
                    protocolVersion: message.params.protocolVersion,
                    capabilities: { tools: { listChanged: true } },
                    serverInfo: { name: 'fake', version: '0.1' },
                },
            })
            break
        case 'notifications/initialized':
            break
        case 'notifications/cancelled':
            process.stderr.write(`cancelled ${message.params.requestId}: ${message.params.reason}\n`)
            break
        case 'tools/list':
            if (process.env.FAKE_MCP_LIST_ERROR) {
                send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: 'Missing API token' } })
            } else if (!message.params || !message.params.cursor) {
                send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }], nextCursor: 'page-2' } })
            } else {
                send({ jsonrpc: '2.0', id: message.id, result: { tools: ['fail', 'slow', 'pingme', 'crash'].map(name => ({ name, inputSchema: { type: 'object' } })) } })
            }
            break
        case 'tools/call': {
            const { name, arguments: args } = message.params
            if (name === 'echo') {
                send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: `echo: ${args.text}` }] } })
            } else if (name === 'fail') {
                send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'bad input' }], isError: true } })
            } else if (name === 'pingme') {
                waitingForPing.set('server-ping-1', message.id)
                send({ jsonrpc: '2.0', id: 'server-ping-1', method: 'ping' })
            } else if (name === 'crash') {
                process.stderr.write('boom: something broke\n')
                process.exit(3)
            } else if (name !== 'slow') {
                send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: `Unknown tool: ${name}` } })
            }
            break
        }
        default:
            if (message.id !== undefined) {
                send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
            }
    }
})
