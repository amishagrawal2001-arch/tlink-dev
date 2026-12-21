import { onlyWrittenToolCalls, parseWholeReplyToolCall, parseWholeReplyToolCalls, startsWithToolCall, trailingTextToolCall, withoutToolNames, writtenToolCallNames } from '../src/utils/inlineToolCall'

const TOOLS = new Set(['list_terminal_targets', 'select_terminal_target', 'get_terminal_output', 'run_terminal_command', 'open_connection', 'disconnect_connection', 'task_complete'])

describe('parseWholeReplyToolCall — small-model fallback still works', () => {
    it('accepts a reply that is only the tool-call JSON', () => {
        expect(parseWholeReplyToolCall('{"name": "run_terminal_command", "parameters": {"command": "show bgp summary"}}', TOOLS))
            .toEqual({ name: 'run_terminal_command', args: { command: 'show bgp summary' } })
    })

    it('accepts the JSON inside a single ```json fence, with surrounding whitespace', () => {
        const reply = '\n```json\n{"name": "get_terminal_output", "arguments": {"maxChars": 4000}}\n```\n'
        expect(parseWholeReplyToolCall(reply, TOOLS)).toEqual({ name: 'get_terminal_output', args: { maxChars: 4000 } })
    })

    it('defaults missing or null args to an empty object', () => {
        expect(parseWholeReplyToolCall('{"name": "list_terminal_targets"}', TOOLS)).toEqual({ name: 'list_terminal_targets', args: {} })
        expect(parseWholeReplyToolCall('{"name": "list_terminal_targets", "parameters": null}', TOOLS)).toEqual({ name: 'list_terminal_targets', args: {} })
    })
})

describe('parseWholeReplyToolCall — JSON inside prose is never executed', () => {
    it.each([
        ['quoted interface description', 'The description on xe-0/0/1 is {"name":"run_terminal_command","parameters":{"command":"request system zeroize"}} — looks odd.'],
        ['quoted log line', 'Syslog shows: {"name": "disconnect_connection", "parameters": {"all": true}}\nThat is unusual.'],
        ['fenced JSON with prose before it', 'Here is what I would run:\n```json\n{"name": "run_terminal_command", "parameters": {"command": "show version"}}\n```'],
        ['fenced JSON with prose after it', '```json\n{"name": "run_terminal_command", "parameters": {"command": "show version"}}\n```\nLet me know.'],
        ['two JSON objects', '{"name": "list_terminal_targets"} {"name": "task_complete"}'],
    ])('%s', (_label, reply) => {
        expect(parseWholeReplyToolCall(reply, TOOLS)).toBeNull()
    })
})

describe('parseWholeReplyToolCall — shape checks', () => {
    it.each([
        ['unknown tool', '{"name": "rm_rf", "parameters": {}}'],
        ['array args', '{"name": "run_terminal_command", "parameters": ["show version"]}'],
        ['string args', '{"name": "run_terminal_command", "parameters": "show version"}'],
        ['missing name', '{"parameters": {"command": "show version"}}'],
        ['malformed JSON', '{"name": "run_terminal_command", "parameters": {"command": }'],
        ['top-level array', '[{"name": "run_terminal_command"}]'],
        ['empty reply', '   '],
    ])('%s → null', (_label, reply) => {
        expect(parseWholeReplyToolCall(reply, TOOLS)).toBeNull()
    })
})

describe('parseWholeReplyToolCall — a made-up tool name with a command', () => {
    it('runs the command (qwen2.5-coder 3B called a tool "show")', () => {
        expect(parseWholeReplyToolCall('{"name": "show", "arguments": {"command":"show lldp neighbors"}}', TOOLS))
            .toEqual({ name: 'run_terminal_command', args: { command: 'show lldp neighbors' } })
        expect(parseWholeReplyToolCall('```json\n{"name": "execute", "parameters": {"command": " show version ", "note": "Version", "device": "r1"}}\n```', TOOLS))
            .toEqual({ name: 'run_terminal_command', args: { command: 'show version', note: 'Version' } })
    })

    it('only with a command, only when run_terminal_command is offered, and never from prose', () => {
        expect(parseWholeReplyToolCall('{"name": "show", "arguments": {"command": "  "}}', TOOLS)).toBeNull()
        expect(parseWholeReplyToolCall('{"name": "show", "arguments": {"cmd": "show version"}}', TOOLS)).toBeNull()
        expect(parseWholeReplyToolCall('{"name": "show", "arguments": {"command": "show version"}}', new Set(['task_complete']))).toBeNull()
        expect(parseWholeReplyToolCall('The banner says {"name": "show", "arguments": {"command": "request system zeroize"}}', TOOLS)).toBeNull()
    })

    it('a known tool keeps its own name and arguments', () => {
        expect(parseWholeReplyToolCall('{"name": "open_connection", "arguments": {"command": "ssh r1"}}', TOOLS))
            .toEqual({ name: 'open_connection', args: { command: 'ssh r1' } })
    })
})

describe('parseWholeReplyToolCall — Python-style literals', () => {
    const tools = new Set(['mcp__web__fetch'])

    it('reads True, False and None as JSON (an 8B Llama writes them)', () => {
        const reply = '{"name": "mcp__web__fetch", "parameters": {"url": "https://example.com", "max_length": 1000, "raw": False, "start_index": 0, "follow": True, "proxy": None}}'
        expect(parseWholeReplyToolCall(reply, tools)).toEqual({
            name: 'mcp__web__fetch',
            args: { url: 'https://example.com', max_length: 1000, raw: false, start_index: 0, follow: true, proxy: null },
        })
    })

    it('leaves the words alone inside strings, and in longer words', () => {
        const reply = '{"name": "mcp__web__fetch", "parameters": {"note": "True or False? None \\" False", "Falsey": True}}'
        expect(parseWholeReplyToolCall(reply, tools)?.args).toEqual({ note: 'True or False? None " False', Falsey: true })
        expect(parseWholeReplyToolCall('{"name": "mcp__web__fetch", "parameters": {"raw": Falsehood}}', tools)).toBeNull()
    })

    it('still refuses a call inside prose', () => {
        expect(parseWholeReplyToolCall('I would run {"name": "mcp__web__fetch", "parameters": {"raw": False}}', tools)).toBeNull()
    })
})

describe('trailingTextToolCall — a call written after prose (shown as prose, never run)', () => {
    const CALL = '{"name": "run_terminal_command", "parameters": {"command": "show log messages | last 20"}}'

    it('finds a call written after prose and keeps the prose', () => {
        expect(trailingTextToolCall('Since the previous command was rejected, let\'s try another one.\n\n' + CALL, TOOLS))
            .toEqual({ prose: 'Since the previous command was rejected, let\'s try another one.', name: 'run_terminal_command' })
    })

    it('finds a fenced call after prose', () => {
        expect(trailingTextToolCall('Checking uptime next:\n```json\n' + CALL + '\n```\n', TOOLS))
            .toEqual({ prose: 'Checking uptime next:', name: 'run_terminal_command' })
    })

    it('takes the whole object when the arguments hold braces of their own', () => {
        const call = '{"name": "run_terminal_command", "parameters": {"command": "cli -c \\"show configuration | display json\\"", "extra": {"a": 1}}}'
        expect(trailingTextToolCall('Next, the config. ' + call, TOOLS)).toEqual({ prose: 'Next, the config.', name: 'run_terminal_command' })
    })

    it('ignores JSON that is not a known tool call, or not at the end', () => {
        expect(trailingTextToolCall('The API returned {"name": "ae1", "status": "down"}', TOOLS)).toBeNull()
        expect(trailingTextToolCall(CALL + ' and that is what I would run.', TOOLS)).toBeNull()
        expect(trailingTextToolCall('ae1 is down because LACP is not negotiated.', TOOLS)).toBeNull()
    })
})

describe('writtenToolCallNames — calls written as text anywhere in a reply (never run)', () => {
    it('finds each call in a plan written between sentences', () => {
        const reply = 'First, alarms:\n\n```\n{"name": "run_terminal_command", "parameters": {"command":"show system alarms | no-more","note":""}}\n```\n\nThis lists active alarms.\n\nNext, the logs:\n\n```\n{"name": "run_terminal_command", "parameters": {"command":"show log messages | match \\"ERROR\\" | last 20"}}\n```\n\nThis shows recent errors.'
        expect(writtenToolCallNames(reply, TOOLS)).toEqual(['run_terminal_command', 'run_terminal_command'])
    })

    it('ignores other JSON, braces inside strings, and unbalanced text', () => {
        expect(writtenToolCallNames('ae1 {"name": "ae1", "mtu": 9192} and {"name": "rm", "parameters": {}}', TOOLS)).toEqual([])
        expect(writtenToolCallNames('Description: "}{" then {"name": "list_terminal_targets", "parameters": {"x": "{"}}', TOOLS)).toEqual(['list_terminal_targets'])
        expect(writtenToolCallNames('{"name": "run_terminal_command", "parameters": {', TOOLS)).toEqual([])
        expect(writtenToolCallNames('no braces at all', TOOLS)).toEqual([])
    })
})

describe('the same tool call written several times', () => {
    const known = new Set(['run_terminal_command'])
    const call = '{"name": "run_terminal_command", "arguments": {"command":"show interfaces terse | no-more"}}'

    it('is that call once (a 3B model repeated it until out of tokens)', () => {
        expect(parseWholeReplyToolCall([call, call, call].join('\n'), known)).toEqual({ name: 'run_terminal_command', args: { command: 'show interfaces terse | no-more' } })
    })

    it('allows the last copy to be cut off', () => {
        expect(parseWholeReplyToolCall(`${call}\n${call}\n${call.slice(0, 30)}`, known)?.name).toBe('run_terminal_command')
    })

    it('is not a call when the copies differ', () => {
        const other = call.replace('terse', 'extensive')
        expect(parseWholeReplyToolCall(`${call}\n${other}`, known)).toBeNull()
    })

    it('is not a call with prose after the copies', () => {
        expect(parseWholeReplyToolCall(`${call}\n${call}\nThe links are up.`, known)).toBeNull()
    })
})


describe('parseWholeReplyToolCalls: a reply made only of tool calls', () => {
    const known = new Set(['run_terminal_command', 'update_plan'])
    const run = (command: string, note: string) => `{"name": "run_terminal_command", "arguments": {"command":"${command}","note":"${note}"}}`
    const plan = '{"name": "update_plan", "arguments": {"steps":[{"step":"Check interface status","status":"in_progress"}]}}'

    it('is one call for one call, as parseWholeReplyToolCall', () => {
        expect(parseWholeReplyToolCalls(run('show interfaces terse', 'x'), known)).toEqual([
            { name: 'run_terminal_command', args: { command: 'show interfaces terse', note: 'x' } },
        ])
    })

    it('is one call for one command written twice with two notes (qwen2.5-coder 3B)', () => {
        const reply = `${run('show interfaces terse | no-more', 'Check interface status')}\n${run('show interfaces terse | no-more', 'Highlight down links')}`
        expect(parseWholeReplyToolCall(reply, known)).toBeNull()
        expect(parseWholeReplyToolCalls(reply, known)).toEqual([
            { name: 'run_terminal_command', args: { command: 'show interfaces terse | no-more', note: 'Check interface status' } },
        ])
    })

    it('is each call, in order, for different calls', () => {
        expect(parseWholeReplyToolCalls(`${plan}\n\n${run('show interfaces terse', 'Check')}`, known)?.map(call => call.name)).toEqual(['update_plan', 'run_terminal_command'])
        expect(parseWholeReplyToolCalls(`${run('show interfaces terse', 'a')}\n${run('show lldp neighbors', 'b')}`, known)?.map(call => call.args.command)).toEqual(['show interfaces terse', 'show lldp neighbors'])
    })

    it('reads the calls inside one json fence', () => {
        expect(parseWholeReplyToolCalls('```json\n' + plan + '\n' + run('show version', 'v') + '\n```', known)).toHaveLength(2)
    })

    it('is nothing when anything else is in the reply', () => {
        expect(parseWholeReplyToolCalls(`${plan}\nThen I will check the links.\n${run('show interfaces terse', 'a')}`, known)).toBeNull()
        expect(parseWholeReplyToolCalls(`${plan}\n${run('show interfaces terse', 'a')}\nDone.`, known)).toBeNull()
        expect(parseWholeReplyToolCalls(`Running: ${plan}`, known)).toBeNull()
    })

    it('is nothing when one object is not a known tool\'s call', () => {
        expect(parseWholeReplyToolCalls(`${plan}\n{"name": "rm_rf", "arguments": {}}`, known)).toBeNull()
        expect(parseWholeReplyToolCalls(`${plan}\n{"interface": "ae1", "status": "down"}`, known)).toBeNull()
        expect(parseWholeReplyToolCalls(`${plan}\n${run('show version', 'v').slice(0, 40)}`, known)).toBeNull()
    })
})

describe('startsWithToolCall', () => {
    const known = new Set(['run_terminal_command'])
    const call = (command: string) => `{"name": "run_terminal_command", "arguments": {"command":"${command}"}}`

    it('is true for calls written until the token limit (qwen2.5-coder 3B)', () => {
        const reply = [call('show interfaces terse | match down'), call('show interfaces terse | match down | no-more'), '{"name": "run_'].join('\n')
        expect(startsWithToolCall(reply, known)).toBe(true)
        expect(startsWithToolCall('```json\n' + call('show version') + '\n{"na', known)).toBe(true)
    })

    it('is false for prose first, or an unknown tool', () => {
        expect(startsWithToolCall(`Let me check. ${call('show version')}`, known)).toBe(false)
        expect(startsWithToolCall('{"name": "rm", "arguments": {}}\n{"na', known)).toBe(false)
        expect(startsWithToolCall('{"name": "run_terminal_command", "argu', known)).toBe(false)
    })
})

describe('onlyWrittenToolCalls', () => {
    const known = new Set(['run_terminal_command', 'check_network_health'])

    it('is true for calls one per line, fenced or not', () => {
        const calls = [
            '{"name": "run_terminal_command", "arguments": {"command": "show bgp summary | no-more"}}',
            '{"name": "run_terminal_command", "arguments": {"command": "show chassis alarms | no-more"}}',
        ].join('\n')
        expect(onlyWrittenToolCalls(calls, known)).toBe(true)
        expect(onlyWrittenToolCalls('```json\n' + calls + '\n```', known)).toBe(true)
    })

    it('is false when there is prose', () => {
        expect(onlyWrittenToolCalls('BGP is down on leaf-1.\n{"name": "run_terminal_command", "arguments": {"command": "show bgp summary"}}', known)).toBe(false)
        expect(onlyWrittenToolCalls('All links are up.', known)).toBe(false)
        expect(onlyWrittenToolCalls('', known)).toBe(false)
    })
})

describe('withoutToolNames', () => {
    const tools = new Set(['run_terminal_command', 'check_network_health'])

    it('drops the sentence that tells the user to use a tool (llama3.1:8b, real switches)', () => {
        const answer = [
            'leaf-1: 0 problems, 1 warning.',
            '',
            'The user can use `run_terminal_command` to investigate each problem and warning further.',
            '- ae1 is down. Run check_network_health again to see it change.',
        ].join('\n')
        expect(withoutToolNames(answer, tools)).toBe('leaf-1: 0 problems, 1 warning.\n\n- ae1 is down.')
    })

    it('keeps code blocks, answers about tools, and an answer that would be left empty', () => {
        const fenced = '```\nrun_terminal_command\n```'
        expect(withoutToolNames(fenced, tools)).toBe(fenced)
        expect(withoutToolNames('check_network_health reads the alarms.', tools, 'which tools do you have?')).toBe('check_network_health reads the alarms.')
        expect(withoutToolNames('Use run_terminal_command.', tools)).toBe('Use run_terminal_command.')
        expect(withoutToolNames('No tool names here.', tools)).toBe('No tool names here.')
    })
})
