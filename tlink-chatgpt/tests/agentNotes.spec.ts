import {
    NO_FINAL_ANSWER_NOTE,
    planLeftNote,
    incompleteCallNote,
    isAgentNote,
    pendingChangeNote,
    withoutCopiedAppNotes,
    expiredChangesNote,
    repeatedCallNote,
    replayedAssistantContent,
    roundLimitNote,
    withoutAgentNotes,
    withoutRetriedQuestions,
    writtenCallNote,
} from '../src/utils/agentNotes'
import { parseWholeReplyToolCall } from '../src/utils/inlineToolCall'
import { openAiStopNotice } from '../src/providers/agentStops'
import { anthropicStopNotice } from '../src/providers/anthropicAgent'
import { NO_CHANGE_NEEDED_NOTE, NOTHING_CHANGED_NOTE, NOTHING_CHECKED_NOTE, NOTHING_READ_NOTE, untouchedDevicesNote } from '../src/utils/agentProgress'
import { withUnreportedFindingsNote } from '../src/utils/networkHealth'

const TOOLS = new Set(['run_terminal_command', 'list_terminal_targets', 'get_terminal_output'])
const CALL = '{"name": "run_terminal_command", "arguments": {"command":"show interfaces terse","note":"Show interface terse output"}}'

describe('agent notes', () => {
    test('every note the app writes is recognised', () => {
        const notes = [
            writtenCallNote('run_terminal_command'),
            writtenCallNote('junos.get_config'),
            incompleteCallNote(['run_terminal_command', 'update_plan']),
            NO_FINAL_ANSWER_NOTE,
            roundLimitNote(10),
            roundLimitNote(10, ['run_terminal_command']),
            repeatedCallNote('run_terminal_command', 'Rephrase or try a different approach.'),
            openAiStopNotice('length'),
            openAiStopNotice('content_filter'),
            anthropicStopNotice('max_tokens', 4096),
            anthropicStopNotice('refusal', 4096),
            anthropicStopNotice('model_context_window_exceeded', 4096),
            anthropicStopNotice('', 4096),
            anthropicStopNotice('pause_turn_unknown', 4096),
        ]
        for (const note of notes) {
            expect(note).toBeTruthy()
            expect(isAgentNote(note!)).toBe(true)
            expect(isAgentNote(`_${note}_`)).toBe(true)
        }
    })

    test('ordinary text is not a note', () => {
        expect(isAgentNote('The model wrote a summary of the interfaces.')).toBe(false)
        expect(isAgentNote('ae1 is down: LACP partner Defaulted.')).toBe(false)
        expect(isAgentNote('')).toBe(false)
    })
})

describe('copies of the notes in a reply', () => {
    test('the reply from the screenshot: the call, then a copied note in a code block', () => {
        const reply = `${CALL}\n\n\`\`\`text\n_${writtenCallNote('run_terminal_command')}_\n\`\`\``
        // Before: not the whole reply, so never run.
        expect(parseWholeReplyToolCall(reply, TOOLS)).toBeNull()
        const cleaned = withoutAgentNotes(reply)
        expect(cleaned).toBe(CALL)
        expect(parseWholeReplyToolCall(cleaned, TOOLS)).toEqual({
            name: 'run_terminal_command',
            args: { command: 'show interfaces terse', note: 'Show interface terse output' },
        })
    })

    test('a copied note in italics, or plain, on its own line', () => {
        expect(withoutAgentNotes(`${CALL}\n\n_${writtenCallNote('run_terminal_command')}_`)).toBe(CALL)
        expect(withoutAgentNotes(`${CALL}\n${writtenCallNote('run_terminal_command')}`)).toBe(CALL)
        expect(withoutAgentNotes(`ae1 is down.\n\n*${roundLimitNote(8)}*`)).toBe('ae1 is down.')
    })

    test('a reply without notes is returned as it is', () => {
        const answer = 'Down links:\n\n```\nae1   up  down\n```\n\nCheck LACP on the far end.\n\n\n'
        expect(withoutAgentNotes(answer)).toBe(answer)
    })

    test('other code blocks stay', () => {
        const reply = `Output:\n\n\`\`\`\nge-0/0/1 up down\n\`\`\`\n\n_${writtenCallNote('run_terminal_command')}_`
        expect(withoutAgentNotes(reply)).toBe('Output:\n\n```\nge-0/0/1 up down\n```')
    })
})

describe('earlier replies sent back to the model', () => {
    test('a reply that was only a call written as text is left out', () => {
        expect(replayedAssistantContent(`${CALL}\n\n_${writtenCallNote('run_terminal_command')}_`, TOOLS)).toBe('')
        // The same, after the model copied the note (as stored and shown).
        const shown = `${CALL}\n\n\`\`\`text\n_${writtenCallNote('run_terminal_command')}_\n\`\`\`\n\n_${writtenCallNote('run_terminal_command')}_`
        expect(replayedAssistantContent(shown, TOOLS)).toBe('')
        // A note on its own (the model wrote nothing else).
        expect(replayedAssistantContent(writtenCallNote('run_terminal_command'), TOOLS)).toBe('')
    })

    test('prose before a call written as text is kept, without the call', () => {
        const stored = `I'll check the interfaces.\n\n${CALL}\n\n_${writtenCallNote('run_terminal_command')}_`
        expect(replayedAssistantContent(stored, TOOLS)).toBe('I\'ll check the interfaces.')
    })

    test('an answer keeps its text; only the note under it goes', () => {
        expect(replayedAssistantContent(`ae1 is down.\n\n_${roundLimitNote(10)}_`, TOOLS)).toBe('ae1 is down.')
        const answer = 'ae1 is down; et-0/0/0 and et-0/0/2 are up.'
        expect(replayedAssistantContent(answer, TOOLS)).toBe(answer)
    })

    test('a reply that was only several calls written as text is left out', () => {
        const plan = '{"name": "update_plan", "arguments": {"steps":[{"step":"Check interfaces","status":"in_progress"}]}}'
        expect(replayedAssistantContent(`${plan}\n${CALL}\n\n_${writtenCallNote('run_terminal_command')}_`, new Set([...TOOLS, 'update_plan']))).toBe('')
    })

    test('JSON that names no known tool is an answer, not a call', () => {
        const json = '{"name": "ae1", "status": "down"}'
        expect(replayedAssistantContent(json, TOOLS)).toBe(json)
    })
})

describe('questions asked again', () => {
    const Q = 'Check interface status and highlight any down links.'
    test('a retry leaves the question once', () => {
        expect(withoutRetriedQuestions([
            { role: 'user', content: Q },
            { role: 'user', content: `${Q} ` },
            { role: 'user', content: Q },
        ])).toEqual([{ role: 'user', content: Q }])
    })

    test('a different follow-up, and a question asked again after an answer, stay', () => {
        const messages = [
            { role: 'user', content: Q },
            { role: 'user', content: 'and on the spine too' },
            { role: 'assistant', content: 'ae1 is down.' },
            { role: 'user', content: 'and on the spine too' },
        ]
        expect(withoutRetriedQuestions(messages)).toEqual(messages)
    })
})

describe('copies of the app\'s answer notes in a reply', () => {
    // From a real run (names changed): asked to remove an underlay from two
    // more switches, the model changed nothing on lab-leaf-1 and copied the
    // notes from an earlier answer with its name.
    const copied = [
        'The configuration change on lab-leaf-1 is still rolling back by itself.',
        '',
        '_Also found by the health check:_',
        '- lab-leaf-1: ⚠ WARNING Minor chassis alarm: FPC 0 Voltage Threshold Crossed.',
        '- lab-leaf-1: ⚠ WARNING Minor system alarm: FPC 0 Voltage Threshold Crossed.',
        '',
        `_${pendingChangeNote('lab-leaf-1', '06:59 AM')}_`,
    ].join('\n')

    test('the findings list and the pending-change line go; the model\'s own sentence stays', () => {
        expect(withoutCopiedAppNotes(copied)).toBe('The configuration change on lab-leaf-1 is still rolling back by itself.')
    })

    test('the notes as the app writes them are recognised', () => {
        const findings = withUnreportedFindingsNote('BGP is down.', new Map([['lab-spine-1', [{ severity: 'problem' as const, check: 'bgp' as const, text: 'BGP peer 10.0.0.1 is Idle' }]]]))
        expect(findings).toContain('Also found by the health check')
        expect(withoutCopiedAppNotes(findings)).toBe('BGP is down.')
        for (const note of [NOTHING_CHECKED_NOTE, NOTHING_READ_NOTE, NOTHING_CHANGED_NOTE.replace(/^_|_$/g, ''), NO_CHANGE_NEEDED_NOTE.replace(/^_|_$/g, ''), untouchedDevicesNote(['lab-leaf-1', 'lab-leaf-2'])]) {
            expect(withoutCopiedAppNotes(`All links are up.\n\n_${note}_`)).toBe('All links are up.')
        }
        const two = `_${pendingChangeNote('lab-leaf-1', '06:59 AM')} ${pendingChangeNote('lab-leaf-2', '07:01 AM')}_`
        expect(withoutCopiedAppNotes(`Removed on both.\n\n${two}`)).toBe('Removed on both.')
    })

    test('a reply without copies is returned as it is', () => {
        const answer = 'BGP is down on lab-leaf-1:\n\n- peer 10.0.0.1 Idle\n- peer 10.0.0.3 Active\n'
        expect(withoutCopiedAppNotes(answer)).toBe(answer)
    })

    test('an earlier reply is sent back without its pending-change line, which is out of date by then', () => {
        const stored = `Removed on lab-leaf-1.\n\n_${pendingChangeNote('lab-leaf-1', '06:59 AM')}_`
        expect(replayedAssistantContent(stored, TOOLS)).toBe('Removed on lab-leaf-1.')
    })
})

describe('changes the devices rolled back by themselves', () => {
    it('names each change and when it rolled back', () => {
        expect(expiredChangesNote([{ terminal: 'lab-leaf-1', at: '01:10' }]))
            .toBe('The change on lab-leaf-1 wasn\'t kept in time, so the device rolled it back by itself at 01:10: its configuration is as it was before the change.')
        expect(expiredChangesNote([{ terminal: 'lab-spine-1', at: '01:10' }, { terminal: 'lab-leaf-1', at: '01:11' }, { terminal: 'lab-leaf-2' }]))
            .toBe('The changes on lab-spine-1 (01:10), lab-leaf-1 (01:11) and lab-leaf-2 weren\'t kept in time, so the devices rolled them back by themselves: their configuration is as it was before the change.')
        expect(expiredChangesNote([])).toBe('')
    })

    it('drops a copy of the note from the model\'s reply', () => {
        const copied = `BGP is down on lab-spine-1.\n\n_${expiredChangesNote([{ terminal: 'lab-leaf-1', at: '01:10' }])}_`
        expect(withoutCopiedAppNotes(copied).trim()).toBe('BGP is down on lab-spine-1.')
    })
})

describe('an underlay plan applied on some devices only', () => {
    it('names the devices done and those left', () => {
        expect(planLeftNote(['lab-spine-1'], ['lab-leaf-1', 'lab-leaf-2']))
            .toBe('The underlay plan is applied on lab-spine-1 but not yet on lab-leaf-1 and lab-leaf-2: BGP on the links between them comes up only once both ends are configured. Ask to apply the rest of the plan to finish it.')
        expect(planLeftNote([], ['lab-leaf-1'])).toBe('')
        expect(planLeftNote(['lab-spine-1'], [])).toBe('')
    })

    it('drops a copy of the note from the model\'s reply', () => {
        const copied = `The changes on lab-spine-1 are as expected.\n\n_${planLeftNote(['lab-spine-1', 'lab-leaf-1'], ['lab-leaf-2'])}_`
        expect(withoutCopiedAppNotes(copied).trim()).toBe('The changes on lab-spine-1 are as expected.')
    })
})
