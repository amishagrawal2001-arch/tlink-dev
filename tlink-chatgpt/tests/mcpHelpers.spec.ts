import { dedupeNames, formatKeyValueLines, importMcpServersJson, isMcpServerSetUp, mcpCommandFingerprint, normalizeMcpServers, parseKeyValueLines, quoteShellArg } from '../src/mcp/config'
import { SseParser } from '../src/mcp/sse'
import { coerceMcpArgs, describeMcpTool, formatMcpResult, isMcpToolName, mcpResultHeadline, mcpServerSlug, mcpToolName, toParametersSchema } from '../src/mcp/tools'
import { describeAgentToolCall } from '../src/utils/agentProgress'

describe('MCP tool names', () => {
    it('namespaces tools by server, within 64 safe characters', () => {
        expect(mcpServerSlug('My Files!')).toBe('my_files')
        expect(mcpToolName('files', 'read_file')).toBe('mcp__files__read_file')
        expect(mcpToolName('files', 'read.file/v2')).toBe('mcp__files__read_file_v2')
        const long = mcpToolName('a-very-long-server-name', 'an_extremely_long_tool_name_that_goes_on_and_on')
        expect(long).toHaveLength(64)
        expect(long).toMatch(/^[a-zA-Z0-9_-]+$/)
        expect(long).not.toBe(mcpToolName('a-very-long-server-name', 'an_extremely_long_tool_name_that_goes_on_and_ON'))
        expect(isMcpToolName(long)).toBe(true)
        expect(isMcpToolName('run_on_terminals')).toBe(false)
    })

    it('shows MCP calls in the agent trail by server and tool', () => {
        expect(describeAgentToolCall('mcp__files__read_file', { path: '/x' })).toEqual({ text: 'MCP files: read_file' })
        expect(describeAgentToolCall('something_else', {})).toEqual({ text: 'Call something_else' })
    })
})

describe('MCP tool schemas and results', () => {
    it('turns an input schema into function parameters', () => {
        expect(toParametersSchema({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }))
            .toEqual({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] })
        expect(toParametersSchema(undefined)).toEqual({ type: 'object', properties: {} })
        expect(toParametersSchema({ type: 'object' })).toEqual({ type: 'object', properties: {} })
    })

    it('says which server a tool comes from', () => {
        expect(describeMcpTool('files', { name: 'read_file', description: 'Read a file.' })).toBe('[MCP server "files"] Read a file.')
        expect(describeMcpTool('files', { name: 'x' })).toBe('[MCP server "files"] x')
    })

    it('formats results as text, summarising what it does not pass on', () => {
        expect(formatMcpResult({ content: [{ type: 'text', text: 'line 1' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }] }))
            .toBe('line 1\n[image: image/png, not shown]')
        expect(formatMcpResult({ content: [{ type: 'resource', resource: { uri: 'file:///a.txt', text: 'hello' } }] })).toBe('[resource file:///a.txt]\nhello')
        expect(formatMcpResult({ content: [], structuredContent: { temp: 21 } })).toBe('{\n  "temp": 21\n}')
        expect(formatMcpResult({ content: [], isError: true })).toBe('The tool reported an error without details.')
        expect(formatMcpResult({})).toBe('(no output)')
        expect(formatMcpResult({ content: [{ type: 'text', text: 'x'.repeat(70_000) }] })).toMatch(/… \(cut at 60000 characters\)$/)
    })
})

describe('coerceMcpArgs', () => {
    const schema = { type: 'object', properties: { entities: { type: 'array' }, filter: { type: 'object' }, query: { type: 'string' }, any: {} } }

    it('parses a list or object the model sent as JSON text', () => {
        expect(coerceMcpArgs(schema, { entities: '[{"name": "lab-1"}]', filter: '{"type": "router"}', query: '["kept as text"]' }))
            .toEqual({ entities: [{ name: 'lab-1' }], filter: { type: 'router' }, query: '["kept as text"]' })
    })

    it('leaves anything else for the server to refuse', () => {
        const args = { entities: '[{"observations": ["ip": "10.0.0.1"]}]', filter: '[1]', any: '[1]', other: '[1]' }
        expect(coerceMcpArgs(schema, args)).toEqual(args)
        expect(coerceMcpArgs(schema, { entities: [] })).toEqual({ entities: [] })
        expect(coerceMcpArgs(undefined, { entities: '[]' })).toEqual({ entities: '[]' })
        expect(coerceMcpArgs({ properties: { entities: { type: 'array' } } }, { filter: '{}' })).toEqual({ filter: '{}' })
    })
})

describe('MCP server config', () => {
    it('a server is set up once it has a URL (URL) or a command (Command)', () => {
        expect(isMcpServerSetUp({ transport: 'http', url: '', command: 'npx x' })).toBe(false)
        expect(isMcpServerSetUp({ transport: 'http', url: ' http://localhost:8000/mcp ', command: '' })).toBe(true)
        expect(isMcpServerSetUp({ transport: 'stdio', url: 'http://x', command: '   ' })).toBe(false)
        expect(isMcpServerSetUp({ transport: 'stdio', url: '', command: 'npx -y @modelcontextprotocol/server-filesystem ~' })).toBe(true)
    })

    it('normalises saved servers and keeps their names distinct', () => {
        const servers = normalizeMcpServers([
            { id: 'a', name: 'files', command: 'npx x', env: { TOKEN: 1 } },
            { id: 'b', name: 'Files', transport: 'http', url: 'http://x/mcp' },
            { name: '' },
            'junk',
        ])
        expect(servers.map(server => [server.id, server.name, server.transport, server.enabled])).toEqual([
            ['a', 'files', 'stdio', true],
            ['b', 'Files-2', 'http', true],
        ])
        expect(servers[0].env).toEqual({ TOKEN: '1' })
        expect(dedupeNames(servers)).toEqual(servers)
    })

    it('dedupes long names whose slugs collide (inside the 24 characters)', () => {
        const names = dedupeNames(normalizeMcpServers([
            { name: 'github-enterprise-server-prod', command: 'a' },
            { name: 'github-enterprise-server-staging', command: 'b' },
            { name: 'github-enterprise-server-qa', command: 'c' },
        ])).map(item => item.name)
        expect(names).toEqual(['github-enterprise-server-prod', 'github-enterprise-serv-2', 'github-enterprise-serv-3'])
        expect(new Set(names.map(mcpServerSlug)).size).toBe(3)
    })

    it('quotes command-line arguments for the shell', () => {
        expect(quoteShellArg('/Users/me/projects', false)).toBe('/Users/me/projects')
        expect(quoteShellArg('My Docs', false)).toBe('\'My Docs\'')
        expect(quoteShellArg('it\'s', false)).toBe('\'it\'\\\'\'s\'')
        expect(quoteShellArg('C:\\My Docs', true)).toBe('"C:\\My Docs"')
    })

    it('imports the mcpServers JSON other apps use', () => {
        const { servers, warnings } = importMcpServersJson(JSON.stringify({
            mcpServers: {
                files: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/Users/me/My Docs'], env: { DEBUG: '1' } },
                remote: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer x' } },
                legacy: { type: 'sse', url: 'http://localhost:9000/sse' },
                broken: { foo: 1 },
            },
        }), false)
        expect(servers.map(server => [server.name, server.transport])).toEqual([['files', 'stdio'], ['remote', 'http'], ['legacy', 'http']])
        expect(servers[0].command).toBe('npx -y @modelcontextprotocol/server-filesystem \'/Users/me/My Docs\'')
        expect(servers[0].env).toEqual({ DEBUG: '1' })
        expect(servers[1].headers).toEqual({ Authorization: 'Bearer x' })
        // Pasted JSON can't pre-approve tools.
        expect(importMcpServersJson(JSON.stringify({ mcpServers: { x: { command: 'y', autoApprove: ['write_file'] } } }), false).servers[0].autoApprove).toEqual([])
        expect(warnings).toEqual([
            'legacy: uses the older SSE transport, which AI Chat doesn\'t support; it\'s added, but may not connect.',
            'broken: skipped (needs "command" or "url").',
        ])
        expect(importMcpServersJson('{"servers": {"gh": {"url": "https://api.example/mcp"}}}', false).servers[0].name).toBe('gh')
        expect(() => importMcpServersJson('{nope', false)).toThrow(/^Not valid JSON/)
        expect(() => importMcpServersJson('[1, 2]', false)).toThrow(/Expected an object/)
    })

    it('reads and writes the env and header text areas', () => {
        expect(parseKeyValueLines('A=1\n bad line \nB = two=2\n=x', '=')).toEqual({ A: '1', B: 'two=2' })
        expect(parseKeyValueLines('Authorization: Bearer a:b', ':')).toEqual({ Authorization: 'Bearer a:b' })
        expect(formatKeyValueLines({ A: '1', B: '2' }, '=')).toBe('A=1\nB=2')
        expect(formatKeyValueLines({ Authorization: 'x' }, ':')).toBe('Authorization: x')
    })
})

describe('SseParser', () => {
    it('assembles events across chunks and line endings', () => {
        const parser = new SseParser()
        expect(parser.feed(': comment\n\nevent: message\ndata: {"a"')).toEqual([])
        expect(parser.feed(':1}\r\n\r\ndata: line 1\ndata: line 2\n\n')).toEqual([
            { event: 'message', data: '{"a":1}', id: undefined },
            { event: 'message', data: 'line 1\nline 2', id: undefined },
        ])
    })

    it('waits for \\r\\n split across chunks, and flushes the last event at the end', () => {
        const parser = new SseParser()
        expect(parser.feed('id: 7\rdata: x\r')).toEqual([])
        expect(parser.feed('\n\r\n')).toEqual([{ event: 'message', data: 'x', id: '7' }])
        expect(parser.feed('data: tail')).toEqual([])
        expect(parser.end()).toEqual([{ event: 'message', data: 'tail', id: '7' }])
    })
})

describe('mcpCommandFingerprint', () => {
    it('changes with the command or any environment value, not with the order of variables', () => {
        const base = mcpCommandFingerprint({ command: 'npx server', env: { A: '1', B: '2' } })
        expect(mcpCommandFingerprint({ command: 'npx server', env: { B: '2', A: '1' } })).toBe(base)
        expect(mcpCommandFingerprint({ command: 'npx other', env: { A: '1', B: '2' } })).not.toBe(base)
        expect(mcpCommandFingerprint({ command: 'npx server', env: { A: '1', B: '2', NODE_OPTIONS: '--require x' } })).not.toBe(base)
        expect(mcpCommandFingerprint({ command: 'npx server', env: { A: '1', B: '3' } })).not.toBe(base)
    })
})

describe('mcpResultHeadline', () => {
    it('lists the top-level fields of a JSON result instead of its bare "{" line', () => {
        const time = JSON.stringify({ timezone: 'America/Los_Angeles', datetime: '2026-12-13T10:42:10-08:00', is_dst: false, extra: { a: 1 }, list: [1, 2] }, null, 2)
        expect(mcpResultHeadline(time)).toBe('timezone: America/Los_Angeles, datetime: 2026-12-13T10:42:10-08:00, is_dst: false, extra: {…}, list: [2]')
    })

    it('counts a JSON list and shows its first item', () => {
        expect(mcpResultHeadline(JSON.stringify([{ name: 'r1' }, { name: 'r2' }], null, 2))).toBe('2 items — name: r1')
        expect(mcpResultHeadline('[]')).toBe('0 items')
    })

    it('keeps the first line of text, and the start of cut-off JSON on one line', () => {
        expect(mcpResultHeadline('\nHostname: r1\nModel: mx204')).toBe('Hostname: r1')
        expect(mcpResultHeadline('{\n  "a": 1,\n  "b": ')).toBe('{ "a": 1, "b":')
    })
})
