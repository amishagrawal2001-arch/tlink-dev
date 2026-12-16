import {
    AGENT_PLAN_MAX_STEPS,
    announcesNextStep,
    asksToRunCommands,
    countDeviceRead,
    describeAgentToolCall,
    describeRunOutcome,
    deviceRejection,
    isClosingPlanUpdate,
    normalizeAgentTrail,
    normalizePlanSteps,
    summarizeAgentSteps,
    targetList,
    toolArgumentsSignature,
    toolResultForModel,
    TOOL_USE_MAX_LINES,
    toolUseHistoryNote,
    toolUseLines,
    trimMiddle,
    withNothingReadNote,
} from '../src/utils/agentProgress'

describe('asksToRunCommands', () => {
    it('spots a reply that ends asking permission to run commands', () => {
        expect(asksToRunCommands('**On the far end:** check uptime.\n\nShould I run steps 1–3?')).toBe(true)
        expect(asksToRunCommands('Want me to run these on both switches?')).toBe(true)
        expect(asksToRunCommands('Do you want me to check the LACP counters next?')).toBe(true)
        expect(asksToRunCommands('That covers it. Shall I proceed?')).toBe(true)
    })

    it('leaves other questions and answers alone', () => {
        expect(asksToRunCommands('Can I help with anything else?')).toBe(false)
        expect(asksToRunCommands('Would you like me to explain the LACP states?')).toBe(false)
        expect(asksToRunCommands('Would you like me to open a connection to the far end?')).toBe(false)
        expect(asksToRunCommands('Should I run steps 1–3? ae1 is down because LACP timed out.')).toBe(false)
        expect(asksToRunCommands('ae1 is down: LACP timed out on both members.')).toBe(false)
    })
})

describe('announcesNextStep', () => {
    // Endings of real-switch answers from llama3.1:8b, each with no tool call.
    it('spots a reply that ends by announcing the next command', () => {
        expect(announcesNextStep('The Junos version is 25.2X100-D20.6-EVO.\n\nTo get the uptime, I\'ll call another command:')).toBe(true)
        expect(announcesNextStep('5 alarms are active.\n\nTo further investigate, I will check recent errors in the logs using the command "show log messages".')).toBe(true)
        expect(announcesNextStep('ae1 is down. Let me run show lacp interfaces next.')).toBe(true)
        expect(announcesNextStep('Next, I\'ll look at the LACP state.')).toBe(true)
    })

    it('leaves finished answers alone', () => {
        expect(announcesNextStep('ae1 is down: both members get no LACP PDUs.')).toBe(false)
        expect(announcesNextStep('Please let me know if you would like me to check the logs.')).toBe(false)
        expect(announcesNextStep('I would recommend checking the cabling on et-0/0/10.')).toBe(false)
        expect(announcesNextStep('I will check the logs.\n\nNo errors found; the switch is healthy.')).toBe(false)
        expect(announcesNextStep('')).toBe(false)
    })
})

describe('targetList', () => {
    it('labels a run on targets sent as one string', () => {
        expect(describeAgentToolCall('run_on_terminals', { command: 'show version', targets: '["qfx-01"]' })?.text).toBe('Run on 1 terminal:')
    })

    it('reads targets sent as a list or as one string', () => {
        expect(targetList(['qfx-01', ' r2 '])).toEqual(['qfx-01', 'r2'])
        expect(targetList('[la-fake-01]')).toEqual(['la-fake-01'])
        expect(targetList('["all"]')).toEqual(['all'])
        expect(targetList('qfx-01')).toEqual(['qfx-01'])
        expect(targetList('r1, r2')).toEqual(['r1', 'r2'])
        expect(targetList("['r1', 'r2']")).toEqual(['r1', 'r2'])
    })

    it('gives an empty list for nothing usable', () => {
        expect(targetList(undefined)).toEqual([])
        expect(targetList('')).toEqual([])
        expect(targetList('[]')).toEqual([])
        expect(targetList(42)).toEqual([])
    })
})

describe('toolArgumentsSignature', () => {
    // Real switch, llama3.1:8b: the same blocked call resent with its keys swapped.
    it('gives the same signature whatever order the keys come in', () => {
        const a = toolArgumentsSignature('{"command":"show lldp neighbors | match -port","targets":["qfx-01"]}')
        const b = toolArgumentsSignature('{"targets":["qfx-01"],"command":"show lldp neighbors | match -port"}')
        expect(a).toBe(b)
        expect(toolArgumentsSignature({ b: 1, a: { d: 2, c: 3 } })).toBe(toolArgumentsSignature({ a: { c: 3, d: 2 }, b: 1 }))
    })

    it('still tells different calls apart', () => {
        expect(toolArgumentsSignature('{"command":"show version"}')).not.toBe(toolArgumentsSignature('{"command":"show system uptime"}'))
        expect(toolArgumentsSignature('not json')).toBe('not json')
        expect(toolArgumentsSignature(undefined)).toBe('""')
    })
})

describe('withNothingReadNote', () => {
    // llama3.1:8b, real switch: both commands refused, then "The output of
    // show interface terse is: ge-0/0/1 down …" — never read from it.
    it('adds a note when device commands were tried and none succeeded', () => {
        const count = { tried: 0, read: 0 }
        countDeviceRead(count, 'run_on_terminals', { ok: false, isMcpTool: false })
        countDeviceRead(count, 'update_plan', { ok: true, isMcpTool: false })
        countDeviceRead(count, 'run_on_terminals', { ok: false, isMcpTool: false })
        expect(count).toEqual({ tried: 2, read: 0 })
        expect(withNothingReadNote('ge-0/0/1 is down.', count)).toMatch(/^ge-0\/0\/1 is down\.\n\n_No command succeeded on a device in this run/)
    })

    it('adds nothing when something was read or no command was tried', () => {
        const ran = { tried: 0, read: 0 }
        countDeviceRead(ran, 'run_terminal_command', { ok: false, isMcpTool: false })
        countDeviceRead(ran, 'run_terminal_command', { ok: true, isMcpTool: false })
        expect(withNothingReadNote('ae1 is down.', ran)).toBe('ae1 is down.')
        const screen = { tried: 0, read: 0 }
        countDeviceRead(screen, 'run_terminal_command', { ok: false, isMcpTool: false })
        countDeviceRead(screen, 'get_terminal_output', { ok: true, isMcpTool: false })
        expect(withNothingReadNote('x', screen)).toBe('x')
        const mcp = { tried: 0, read: 0 }
        countDeviceRead(mcp, 'run_terminal_command', { ok: false, isMcpTool: false })
        countDeviceRead(mcp, 'mcp__juniper__execute_junos_command', { ok: true, isMcpTool: true })
        expect(withNothingReadNote('x', mcp)).toBe('x')
        const none = { tried: 0, read: 0 }
        countDeviceRead(none, 'list_terminal_targets', { ok: true, isMcpTool: false })
        expect(withNothingReadNote('Hello.', none)).toBe('Hello.')
    })
})

describe('normalizePlanSteps', () => {
    // llama3.1:8b sent the list as one JSON string.
    it('reads a list sent as JSON text', () => {
        expect(normalizePlanSteps('[{"step": "Check hardware health", "status": "pending"}, {"step": "Check interface status", "status": "pending"}]')).toEqual([
            { step: 'Check hardware health', status: 'pending' },
            { step: 'Check interface status', status: 'pending' },
        ])
        expect(normalizePlanSteps('[not json')).toBeNull()
        expect(normalizePlanSteps('Check things')).toBeNull()
    })

    it('keeps steps and statuses', () => {
        expect(normalizePlanSteps([
            { step: 'Check BGP on core-r1..r3', status: 'done' },
            { step: 'Look at the flapping peer', status: 'in_progress' },
            { step: 'Summarize', status: 'pending' },
        ])).toEqual([
            { step: 'Check BGP on core-r1..r3', status: 'done' },
            { step: 'Look at the flapping peer', status: 'in_progress' },
            { step: 'Summarize', status: 'pending' },
        ])
    })

    it('accepts plain strings and loose status spellings from small models', () => {
        expect(normalizePlanSteps(['List terminals', { step: 'Run checks', status: 'In-Progress' }, { step: 'Report', status: 'completed' }])).toEqual([
            { step: 'List terminals', status: 'pending' },
            { step: 'Run checks', status: 'in_progress' },
            { step: 'Report', status: 'done' },
        ])
    })

    it('drops empty steps, caps the count, and rejects non-lists', () => {
        const many = Array.from({ length: 12 }, (_, i) => ({ step: `step ${i}`, status: 'pending' }))
        expect(normalizePlanSteps(many)).toHaveLength(AGENT_PLAN_MAX_STEPS)
        expect(normalizePlanSteps([{ step: '   ' }, 7])).toBeNull()
        expect(normalizePlanSteps('do things')).toBeNull()
    })
})

describe('describeAgentToolCall', () => {
    it('shows configuration changes with their first line; keeping and undoing have no command (it depends on the device)', () => {
        expect(describeAgentToolCall('propose_config_change', { lines: ['delete interfaces et-0/0/1 unit 0 family ethernet-switching', 'set interfaces et-0/0/1 unit 0 family inet address 192.0.2.1/31'], target: 'qfx-01' }))
            .toEqual({ text: 'Change configuration on qfx-01:', code: expect.stringMatching(/^delete interfaces et-0\/0\/1 unit 0 .*\(\+1 more\)$/) })
        expect(describeAgentToolCall('propose_config_change', { lines: ['set system host-name qfx-01'] })).toEqual({ text: 'Change configuration:', code: 'set system host-name qfx-01' })
        expect(describeAgentToolCall('propose_config_change', { lines: ['interface Ethernet1', 'no switchport', 'exit'], target: 'eos-01' })).toEqual({ text: 'Change configuration on eos-01:', code: 'interface Ethernet1 (+2 more)' })
        expect(describeAgentToolCall('confirm_config_change', {})).toEqual({ text: 'Keep configuration change' })
        expect(describeAgentToolCall('rollback_config_change', { target: 'qfx-01' })).toEqual({ text: 'Roll back configuration change on qfx-01' })
    })

    it('labels runs with the command as code', () => {
        expect(describeAgentToolCall('run_terminal_command', { command: 'show bgp summary' })).toEqual({ text: 'Run', code: 'show bgp summary' })
        expect(describeAgentToolCall('run_on_terminals', { command: 'show bgp summary', targets: ['r1', 'r2', 'r3'] })).toEqual({ text: 'Run on 3 terminals:', code: 'show bgp summary' })
        expect(describeAgentToolCall('run_on_terminals', { command: 'show version', targets: ['all'] })).toEqual({ text: 'Run on all terminals:', code: 'show version' })
    })

    it('never shows a connection password', () => {
        const label = describeAgentToolCall('open_connection', { protocol: 'ssh', target: 'core-r1', username: 'admin', password: 'hunter2' })
        expect(label).toEqual({ text: 'Connect to core-r1' })
    })

    it('hides plan and completion calls', () => {
        expect(describeAgentToolCall('update_plan', { steps: [] })).toBeNull()
        expect(describeAgentToolCall('task_complete', { summary: 'done' })).toBeNull()
    })
})

describe('isClosingPlanUpdate', () => {
    const done = [{ step: 'Check', status: 'done' as const }, { step: 'Explain', status: 'done' as const }]

    it('ends the run when the turn only finishes the plan and answers', () => {
        expect(isClosingPlanUpdate(['update_plan'], 'core-r2 peer 10.0.0.2 is Active.', done)).toBe(true)
    })

    it('keeps going for a plan at the start, unfinished steps, other tools, or no answer', () => {
        expect(isClosingPlanUpdate(['update_plan'], 'I will check each router.', [{ step: 'Check', status: 'in_progress' }])).toBe(false)
        expect(isClosingPlanUpdate(['update_plan', 'run_on_terminals'], 'Checking.', done)).toBe(false)
        expect(isClosingPlanUpdate(['update_plan'], '  ', done)).toBe(false)
        expect(isClosingPlanUpdate([], 'answer', done)).toBe(false)
    })
})

describe('trimMiddle', () => {
    it('leaves short text alone', () => {
        expect(trimMiddle('abc', 10)).toBe('abc')
    })

    it('keeps the head and the tail of long text', () => {
        const text = `HEADER${'x'.repeat(1000)}TAIL`
        const trimmed = trimMiddle(text, 100)
        expect(trimmed.startsWith('HEADER')).toBe(true)
        expect(trimmed.endsWith('TAIL')).toBe(true)
        expect(trimmed).toContain('characters omitted')
    })
})

describe('describeRunOutcome', () => {
    it('says an unanswered command means a dropped connection, not a running command', () => {
        const outcome = describeRunOutcome('no-response', '')
        expect(outcome).toMatch(/^no response: nothing came back/)
        expect(outcome).toContain('reconnect it')
        expect(outcome).toContain('(the command is not running)')
    })

    it('summarizes each status', () => {
        expect(describeRunOutcome('done', 'a\nb\nc')).toBe('3 lines')
        expect(describeRunOutcome('done', '')).toBe('no output')
        expect(describeRunOutcome('timeout', 'partial')).toMatch(/still running after 30 s \(partial: 1 line\)/)
        expect(describeRunOutcome('disconnected', '')).toBe('disconnected')
        expect(describeRunOutcome('stopped', '')).toBe('stopped waiting; the command may still be running there')
        expect(describeRunOutcome('timeout', '')).toMatch(/terminal is busy until it ends or the user interrupts it \(Ctrl\+C\)/)
        expect(describeRunOutcome('timeout', '')).toContain('`timeout 20 <command>`')
    })

    it('says a command was not sent to a terminal still running an earlier one', () => {
        const outcome = describeRunOutcome('busy', "cli -c 'monitor traffic interface et-0/0/0 count 5'")
        expect(outcome).toMatch(/^not sent: that terminal is still running an earlier command \(cli -c 'monitor traffic/)
        expect(outcome).toContain('Ctrl+C')
    })
})

describe('summarizeAgentSteps', () => {
    const trail = { plan: [], steps: [{ text: 'Run', status: 'done' as const }, { text: 'Run', status: 'failed' as const }] }

    it('shows progress while running and failures after', () => {
        expect(summarizeAgentSteps(trail, true)).toBe('Working… 2 steps')
        expect(summarizeAgentSteps(trail, false)).toBe('2 steps, 1 failed')
    })
})

describe('normalizeAgentTrail', () => {
    it('restores a saved trail and treats unfinished steps as failed', () => {
        expect(normalizeAgentTrail({
            plan: [{ step: 'Check', status: 'done' }],
            steps: [{ text: 'Run', code: 'show bgp summary', status: 'running' }, { text: 'List terminals', status: 'done', detail: 'Found 3' }],
        })).toEqual({
            plan: [{ step: 'Check', status: 'done' }],
            steps: [{ text: 'Run', code: 'show bgp summary', status: 'failed' }, { text: 'List terminals', status: 'done', detail: 'Found 3' }],
        })
    })

    it('returns undefined for nothing useful', () => {
        expect(normalizeAgentTrail(undefined)).toBeUndefined()
        expect(normalizeAgentTrail({ plan: [], steps: [] })).toBeUndefined()
    })
})

describe('deviceRejection', () => {
    it('finds how Junos, Cisco/Arista and a shell refuse a command', () => {
        expect(deviceRejection('                    ^\nsyntax error, expecting <command>.\nshow interface brif')).toBe('syntax error, expecting <command>.')
        expect(deviceRejection('error: unknown command: bogus')).toBe('error: unknown command: bogus')
        expect(deviceRejection("show ip bgp summry\n             ^\n% Invalid input detected at '^' marker.")).toBe("% Invalid input detected at '^' marker.")
        expect(deviceRejection('% Incomplete command.')).toBe('% Incomplete command.')
        expect(deviceRejection('bash: show: command not found')).toBe('bash: show: command not found')
        expect(deviceRejection('zsh: command not found: show')).toBe('zsh: command not found: show')
    })

    it('leaves real output alone, logs that mention an error included', () => {
        expect(deviceRejection('Hostname: r1\nModel: qfx5230-64cd')).toBeUndefined()
        expect(deviceRejection("Dec 13 09:58:12  r1 mgd[3120]: UI_CMDLINE_READ_LINE: User 'root', command 'show bogus' syntax error")).toBeUndefined()
        // Only near the top: the 7th line on is the command's own output.
        expect(deviceRejection([...Array(7).fill('line'), 'syntax error'].join('\n'))).toBeUndefined()
    })

    it('says the device rejected it, with its words', () => {
        expect(describeRunOutcome('rejected', '   ^\nsyntax error, expecting <command>.')).toBe('the device rejected the command: syntax error, expecting <command>.')
    })
})

describe('toolResultForModel', () => {
    const output = 'Local Interface    Parent Interface    System Name\net-0/0/0           ae1                 la-fake-02\net-0/0/2           ae1                 la-fake-02'

    it('moves terminal output out of the JSON, so "\\net-0/0/0" stays "et-0/0/0" on its own line', () => {
        const text = toolResultForModel({ ok: true, message: 'r1: 3 lines', data: { command: 'show lldp neighbors', results: [{ terminal: 'r1', status: 'done', output }] } })!
        const [head, ...rest] = text.split('\n\n')
        expect(JSON.parse(head)).toEqual({ ok: true, message: 'r1: 3 lines', data: { command: 'show lldp neighbors', results: [{ terminal: 'r1', status: 'done', output: '(see "output: r1" below)' }] } })
        expect(rest.join('\n\n')).toBe(`--- output: r1 ---\n${output}`)
        expect(text.split('\n')).toContain('et-0/0/0           ae1                 la-fake-02')
    })

    it('numbers the outputs of several terminals and leaves one-line outputs in place', () => {
        const text = toolResultForModel({ ok: true, message: '', data: { results: [{ terminal: 'r1', output }, { terminal: 'r2', output: 'one line' }, { terminal: 'r3', output: '' }] } })!
        const head = JSON.parse(text.split('\n\n')[0])
        expect(head.data.results.map((r: any) => r.output)).toEqual(['(see "output 1: r1" below)', 'one line', ''])
        expect(text).toContain(`--- output 1: r1 ---\n${output}`)
    })

    it('does the same for an MCP result', () => {
        const text = toolResultForModel({ ok: true, message: 'Done.', data: { server: 'juniper', tool: 'execute_junos_command', output } })!
        expect(JSON.parse(text.split('\n\n')[0]).data.output).toBe('(see "output" below)')
        expect(text.endsWith(`--- output ---\n${output}`)).toBe(true)
    })

    it('leaves results without multi-line output to the plain JSON', () => {
        expect(toolResultForModel({ ok: false, message: 'Blocked' })).toBeUndefined()
        expect(toolResultForModel({ ok: true, message: 'x', data: { command: 'show version', results: [{ terminal: 'r1', output: 'one line' }] } })).toBeUndefined()
        expect(toolResultForModel({ ok: true, message: 'x', data: 'a\nb' })).toBeUndefined()
    })
})

describe('toolUseLines / toolUseHistoryNote', () => {
    const trail = {
        plan: [],
        steps: [
            { text: 'List terminals', status: 'done' as const, detail: 'Found 3 terminal target(s).' },
            { text: 'MCP juniper: get_router_list', status: 'done' as const, detail: 'qfx-01: {…}' },
            { text: 'Run on 2 terminals:', code: 'show interfaces terse | match "et-0/0/2:[01]"', status: 'done' as const, detail: 'root@qfx-01: 8 lines; qfx-02: 8 lines' },
            { text: 'Run', code: 'show arp no-resolve', status: 'done' as const, detail: '~/work: 2 lines' },
            { text: 'Run on 1 terminal:', code: 'show vlans M3; show vlans M4', status: 'failed' as const, detail: 'Chains several commands (; && || &)' },
        ],
    }

    it('lists the commands run and MCP tools called, with where and what came back', () => {
        expect(toolUseLines(trail)).toEqual([
            'MCP juniper: get_router_list → qfx-01: {…}',
            'Run on 2 terminals `show interfaces terse | match "et-0/0/2:[01]"` → root@qfx-01: 8 lines; qfx-02: 8 lines',
            'Run `show arp no-resolve` → ~/work: 2 lines',
            'Run on 1 terminal `show vlans M3; show vlans M4` → failed: Chains several commands (; && || &)',
        ])
    })

    // A later turn is sent this list instead of the tool calls. Without the
    // Keep step it didn't know it had kept (or tried to keep) a change.
    it('lists keeping and rolling back a configuration change, and connections', () => {
        const config = {
            plan: [],
            steps: [
                { text: 'Change configuration on sw1:', code: 'delete protocols bgp', status: 'done' as const, detail: 'Committed on sw1 with commit confirmed 5' },
                { text: 'Keep configuration change on sw1', status: 'done' as const, detail: 'Already kept: the change on sw1 was confirmed at 08:15 PM (the user clicked Keep change).' },
                { text: 'Roll back configuration change on sw2', status: 'failed' as const, detail: 'The change on sw2 was already kept.' },
                { text: 'Connect to 192.0.2.7', status: 'done' as const, detail: 'Connected' },
                { text: 'Disconnect all sessions', status: 'done' as const },
                { text: 'Select terminal sw1', status: 'done' as const },
            ],
        }
        expect(toolUseLines(config)).toEqual([
            'Change configuration on sw1 `delete protocols bgp` → Committed on sw1 with commit confirmed 5',
            'Keep configuration change on sw1 → Already kept: the change on sw1 was confirmed at 08:15 PM (the user clicked Keep change).',
            'Roll back configuration change on sw2 → failed: The change on sw2 was already kept.',
            'Connect to 192.0.2.7 → Connected',
            'Disconnect all sessions',
        ])
    })

    it('is empty for a reply that used no tools', () => {
        expect(toolUseLines(undefined)).toEqual([])
        expect(toolUseLines({ plan: [], steps: [{ text: 'Read terminal output', status: 'done' }] })).toEqual([])
        expect(toolUseHistoryNote({ plan: [], steps: [] })).toBe('')
    })

    it('caps a long list and counts the rest', () => {
        const many = { plan: [], steps: Array.from({ length: TOOL_USE_MAX_LINES + 4 }, (_, i) => ({ text: 'Run', code: `show route ${i}`, status: 'done' as const })) }
        const lines = toolUseLines(many)
        expect(lines).toHaveLength(TOOL_USE_MAX_LINES + 1)
        expect(lines[lines.length - 1]).toBe('…and 4 more')
    })

    it('wraps the lines in a note that says it comes from the app', () => {
        const note = toolUseHistoryNote(trail)
        expect(note.startsWith('[Note from the app, not part of the reply: tools this reply used.')).toBe(true)
        expect(note).toContain('\n- Run `show arp no-resolve` → ~/work: 2 lines\n')
        expect(note.endsWith(']')).toBe(true)
    })
})
