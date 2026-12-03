import { parseWholeReplyToolCall } from '../src/utils/inlineToolCall'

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
