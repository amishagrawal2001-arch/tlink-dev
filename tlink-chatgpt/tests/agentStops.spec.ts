import { incompleteToolCalls, openAiStopNotice } from '../src/providers/agentStops'

describe('openAiStopNotice', () => {
    it('blocks a reply cut off at max tokens or filtered', () => {
        expect(openAiStopNotice('length')).toMatch(/cut off at the Max Tokens limit/)
        expect(openAiStopNotice('content_filter')).toMatch(/content filter/)
    })

    it('lets finished replies run their calls (servers that omit finish_reason too)', () => {
        for (const reason of ['tool_calls', 'stop', 'function_call', '']) {
            expect(openAiStopNotice(reason)).toBeUndefined()
        }
    })
})

describe('incompleteToolCalls', () => {
    const call = (name: string, args: unknown) => ({ id: '1', type: 'function', function: { name, arguments: args } })

    it('finds calls whose argument JSON was cut off', () => {
        expect(incompleteToolCalls([
            call('run_on_terminals', '{"command":"show route","targets":["co'),
            call('list_terminal_targets', '{}'),
        ])).toEqual(['run_on_terminals'])
        expect(incompleteToolCalls([call('x', '[1,2]'), call('y', '"text"')])).toEqual(['x', 'y'])
    })

    it('accepts complete objects and calls without arguments', () => {
        expect(incompleteToolCalls([call('a', '{"b":1}'), call('c', ''), call('d', undefined), { junk: true }])).toEqual([])
    })
})
