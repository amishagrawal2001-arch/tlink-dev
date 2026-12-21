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
    toolCallSignature,
    toolResultForModel,
    TOOL_USE_MAX_LINES,
    toolUseHistoryNote,
    withoutEchoedAppNote,
    OUTPUT_CUT_HINT,
    fitOutput,
    fitCaptured,
    updatePartialOutputs,
    withPartialOutputNote,
    withUnappliedConfigNote,
    trackUnappliedConfig,
    configLines,
    UNAPPLIED_CONFIG_NOTE,
    stepOutputs,
    storedTrail,
    STEP_OUTPUT_MAX_CHARS,
    multiDeviceAnswerHint,
    toolUseLines,
    trimMiddle,
    withNothingReadNote,
    withNothingCheckedNote,
    asksAboutDeviceState,
    asksToConfigure,
    asksToRemove,
    NO_CHANGE_NEEDED_NOTE,
    devicesClaimedWithoutRun,
    withUntouchedDevicesNote,
    asksToWriteCode,
    namesDeviceTool,
    NOTHING_CHECKED_NOTE,
    argTrue,
    listFromText,
    NOTHING_CHANGED_NOTE,
    stillPendingNote,
    withNothingChangedNote,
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

describe('describeAgentToolCall (config tools with targets)', () => {
    it('labels topology calls by what they read', () => {
        expect(describeAgentToolCall('discover_topology', { plan: 'true', targets: ['sw-a', 'sw-b'] })).toEqual({ text: 'Map links and plan the underlay on sw-a, sw-b' })
        expect(describeAgentToolCall('discover_topology', { links: '[{"a": "sw-a", "a_port": "et-0/0/1", "b": "sw-b", "b_port": "et-0/0/1"}]' })).toEqual({ text: 'Map the given links on the linked devices' })
        expect(describeAgentToolCall('discover_topology', {})).toEqual({ text: 'Map links (LLDP) on all terminals' })
    })

    it('names the device for planned changes and every device for confirm / rollback', () => {
        expect(describeAgentToolCall('propose_config_change', { from_plan: 'true', targets: "['sw-b', 'sw-c']" })).toEqual({ text: 'Apply the underlay plan on sw-b' })
        expect(describeAgentToolCall('propose_config_change', { target: 'sw-a', lines: ['set a', 'set b'] })).toEqual({ text: 'Change configuration on sw-a:', code: 'set a (+1 more)' })
        expect(describeAgentToolCall('confirm_config_change', { targets: ['sw-a', 'sw-b'] })).toEqual({ text: 'Keep configuration change on sw-a, sw-b' })
        expect(describeAgentToolCall('rollback_config_change', { target: 'sw-a' })).toEqual({ text: 'Roll back configuration change on sw-a' })
    })
})

describe('listFromText and argTrue (small-model arguments)', () => {
    it('reads Python lists of strings and dicts, keeping apostrophes and commas inside items', () => {
        expect(listFromText("['spine-1: set up eBGP, then check', \"leaf-1's uplinks\"]")).toEqual(['spine-1: set up eBGP, then check', "leaf-1's uplinks"])
        expect(listFromText("[{'step': 'Plan', 'status': 'done', 'ok': True, 'x': None}]")).toEqual([{ step: 'Plan', status: 'done', ok: true, x: null }])
        expect(listFromText('["a", "b"]')).toEqual(['a', 'b'])
        expect(listFromText("['unterminated")).toBe("['unterminated")
        expect(listFromText('plain text')).toBe('plain text')
    })

    it('takes true, "true", "yes" and 1 as yes and anything else as no', () => {
        expect([true, 'true', 'True', ' yes ', 1, '1'].map(argTrue)).toEqual([true, true, true, true, true, true])
        expect([false, 'false', 'no', 0, undefined, null, 'maybe'].map(argTrue)).toEqual([false, false, false, false, false, false, false])
    })

    it('lets update_plan take a Python list of plain steps', () => {
        expect(normalizePlanSteps("['lab-a: configure eBGP, both uplinks', 'lab-b: same']")?.map(step => step.step)).toEqual(['lab-a: configure eBGP, both uplinks', 'lab-b: same'])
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

describe('toolCallSignature', () => {
    // qwen2.5-coder 3B on Ollama: one command again, with another note.
    it('is the same for one command with another note', () => {
        const a = toolCallSignature('run_terminal_command', '{"command":"show interfaces terse","note":"Check interface status"}')
        const b = toolCallSignature('run_terminal_command', { note: 'Highlight down links', command: 'show interfaces terse' })
        expect(a).toBe(b)
        expect(a).toBe(toolCallSignature('run_terminal_command', { command: 'show interfaces terse' }))
    })

    it('tells different commands and tools apart', () => {
        const run = toolCallSignature('run_terminal_command', { command: 'show interfaces terse', note: 'x' })
        expect(run).not.toBe(toolCallSignature('run_terminal_command', { command: 'show version', note: 'x' }))
        expect(run).not.toBe(toolCallSignature('get_terminal_output', { command: 'show interfaces terse', note: 'x' }))
        // Another tool's note is one of its arguments.
        expect(toolCallSignature('mcp__x__save', { note: 'a' })).not.toBe(toolCallSignature('mcp__x__save', { note: 'b' }))
        expect(toolCallSignature('run_terminal_command', 'not json')).toBe('run_terminal_command:not json')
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

describe('withoutEchoedAppNote', () => {
    it('drops a copied history note, reworded or not', () => {
        const reply = 'The LLDP neighbors are:\n\n* la-leaf-01 (4 links)\n\n[Note from the app: tools this reply used. Their output is not repeated here.\n- Run `show lldp neighbors | no-more` → la-spine-01: 12 lines\n]'
        expect(withoutEchoedAppNote(reply)).toBe('The LLDP neighbors are:\n\n* la-leaf-01 (4 links)')
        expect(withoutEchoedAppNote('Done.\n[Note from the app, not part of the reply: tools this reply used.]\nMore text.')).toBe('Done.\nMore text.')
    })

    it('leaves other text alone', () => {
        expect(withoutEchoedAppNote('Use [brackets] here.\nA note from the app team.')).toBe('Use [brackets] here.\nA note from the app team.')
    })

    it('drops an unclosed note to the end', () => {
        expect(withoutEchoedAppNote('Answer.\n[Note from the app: tools\n- Run x')).toBe('Answer.')
    })
})

describe('multiDeviceAnswerHint', () => {
    it('says how many devices and to answer per device', () => {
        const hint = multiDeviceAnswerHint(3)
        expect(hint).toContain('3 different devices')
        expect(hint).toContain('device by device')
    })
})

describe('stepOutputs / storedTrail', () => {
    it('keeps each terminal\'s output, trimmed, and skips empty ones', () => {
        const long = 'x'.repeat(STEP_OUTPUT_MAX_CHARS + 500)
        const outputs = stepOutputs({ command: 'show lldp neighbors', results: [
            { terminal: 'la-spine-01', status: 'done', output: 'Local Interface ...\net-0/0/2:0 ...\n' },
            { terminal: 'la-leaf-01', status: 'disconnected', output: '' },
            { terminal: 'la-leaf-02', status: 'done', output: long },
        ] })
        expect(outputs.map(out => out.terminal)).toEqual(['la-spine-01', 'la-leaf-02'])
        expect(outputs[0].text).toBe('Local Interface ...\net-0/0/2:0 ...')
        expect(outputs[1].text.length).toBeLessThan(long.length)
        expect(stepOutputs({ ok: true })).toEqual([])
        expect(stepOutputs(undefined)).toEqual([])
    })

    it('never saves the output with the conversation', () => {
        const trail = { plan: [], steps: [{ text: 'Run on 2 terminals:', code: 'show version', status: 'done' as const, detail: 'a: 3 lines', outputs: [{ terminal: 'a', text: 'secret config' }] }] }
        const stored = storedTrail(trail)
        expect(JSON.stringify(stored)).not.toContain('secret config')
        expect(stored.steps[0]).toEqual({ text: 'Run on 2 terminals:', code: 'show version', status: 'done', detail: 'a: 3 lines' })
        expect(trail.steps[0].outputs).toHaveLength(1)
        expect(normalizeAgentTrail(JSON.parse(JSON.stringify({ ...trail })))?.steps[0]).not.toHaveProperty('outputs')
    })
})

describe('OUTPUT_CUT_HINT', () => {
    it('says the middle is missing and how to see all of it', () => {
        expect(OUTPUT_CUT_HINT).toContain('characters omitted')
        expect(OUTPUT_CUT_HINT).toContain('show interfaces terse')
    })
})

describe('fitOutput', () => {
    const junosInterface = (name: string, link: string) => [
        `Physical interface: ${name}, Enabled, Physical link is ${link}`,
        '  Interface index: 1001, SNMP ifIndex: 501',
        '  Link-level type: Ethernet, MTU: 1514, Speed: 100Gbps, Loopback: Disabled',
        `  Device flags   : Present Running${link === 'Down' ? ' Down' : ''}`,
        '  Logical interface ' + name + '.0 (Index 1301) (SNMP ifIndex 601)',
        '    Flags: Up SNMP-Traps 0x4004000 Encapsulation: ENET2',
        '    Protocol inet, MTU: 1500',
    ].join('\n')
    const names = Array.from({ length: 30 }, (_, i) => `et-0/0/${i}`)
    const showInterfaces = names.map(name => junosInterface(name, name === 'et-0/0/17' ? 'Down' : 'Up')).join('\n')

    it('leaves output that fits alone', () => {
        expect(fitOutput('a\nb', 100)).toEqual({ text: 'a\nb', lost: 'nothing' })
    })

    it('drops the deepest detail first and keeps every interface', () => {
        const fitted = fitOutput(showInterfaces, 9000)
        expect(fitted.lost).toBe('detail')
        expect(fitted.text.length).toBeLessThanOrEqual(9000)
        expect(fitted.text).toContain('Physical interface: et-0/0/17, Enabled, Physical link is Down')
        expect(fitted.text).toContain('Logical interface et-0/0/29.0')
        expect(fitted.text).not.toContain('Encapsulation: ENET2')
        expect(fitted.text.split('\n')[0]).toMatch(/^\[indented detail left out to fit: \d+ of \d+ lines shown\]$/)
    })

    it('keeps only the unindented lines when the detail does not fit', () => {
        const fitted = fitOutput(showInterfaces, 2500)
        expect(fitted.lost).toBe('detail')
        expect(fitted.text).toContain('et-0/0/17, Enabled, Physical link is Down')
        expect(fitted.text).toContain('et-0/0/29, Enabled')
        expect(fitted.text).not.toContain('Logical interface')
    })

    it('cuts the middle when even the unindented lines do not fit', () => {
        const fitted = fitOutput(showInterfaces, 600)
        expect(fitted.lost).toBe('lines')
        expect(fitted.text).toContain('characters omitted')
        expect(fitted.text.length).toBeLessThan(700)
    })

    it('cuts flat tables and configuration in the middle', () => {
        const table = Array.from({ length: 200 }, (_, i) => `et-0/0/${i}   up   up`).join('\n')
        expect(fitOutput(table, 500).lost).toBe('lines')
        const config = Array.from({ length: 40 }, (_, i) => `interfaces {\n    et-0/0/${i} {\n        description uplink-${i};\n    }\n}`).join('\n')
        const fitted = fitOutput(config, 500)
        expect(fitted.lost).toBe('lines')
        expect(fitted.text).toContain('description uplink-0;')
    })
})

describe('partial output note', () => {
    const run = (cut: string[], ...terminals: string[]) => ({ results: terminals.map(terminal => ({ terminal, status: 'done', output: 'x' })), ...cut.length ? { cut } : {} })

    it('names the terminals whose latest output was cut', () => {
        const partial = new Set<string>()
        updatePartialOutputs(partial, run(['la-spine-01'], 'la-spine-01', 'la-leaf-01'))
        expect([...partial]).toEqual(['la-spine-01'])
        expect(withPartialOutputNote('Answer.', partial)).toBe('Answer.\n\n_The output from "la-spine-01" was too long to send in full, so this reply may miss something in it. Expand the step to see what was read, or ask for a shorter or filtered command._')
    })

    it('drops a terminal once a later run there fits', () => {
        const partial = new Set<string>()
        updatePartialOutputs(partial, run(['la-spine-01'], 'la-spine-01'))
        updatePartialOutputs(partial, run([], 'la-spine-01'))
        expect(withPartialOutputNote('Answer.', partial)).toBe('Answer.')
    })

    it('ignores other tools and runs that did not finish', () => {
        const partial = new Set<string>(['la-leaf-01'])
        updatePartialOutputs(partial, undefined)
        updatePartialOutputs(partial, { results: [{ terminal: 'la-leaf-01', status: 'rejected', output: '' }] })
        expect([...partial]).toEqual(['la-leaf-01'])
    })
})

describe('fitCaptured', () => {
    it('is fitOutput when the capture kept everything', () => {
        expect(fitCaptured('a\nb', 100)).toEqual({ text: 'a\nb', lost: 'nothing' })
    })

    it('says the start was not kept and counts it as lost lines', () => {
        const fitted = fitCaptured('et-0/0/98 up\net-0/0/99 down', 100, true)
        expect(fitted.lost).toBe('lines')
        expect(fitted.text).toBe('[the start of this output was not kept: only its last 27 characters]\net-0/0/98 up\net-0/0/99 down')
    })
})

describe('unapplied configuration lines', () => {
    const blocked = { ok: false, data: { unappliedConfig: ['set policy-options prefix-list NEXTERM-TEST 192.0.2.0/24'] } }

    it('adds the lines when the answer only says to apply them', () => {
        // qwen2.5-coder:3b on a real switch: no lines, just this sentence.
        const unapplied = new Set<string>()
        trackUnappliedConfig(unapplied, { toolName: 'run_terminal_command', args: {} }, blocked)
        const answer = withUnappliedConfigNote('User needs to review and apply the configuration lines in a text code block.', unapplied)
        expect(answer).toContain(UNAPPLIED_CONFIG_NOTE)
        expect(answer).toMatch(/```text\nset policy-options prefix-list NEXTERM-TEST 192\.0\.2\.0\/24\n```$/)
    })

    it('leaves an answer that already shows every line alone', () => {
        const unapplied = new Set(['set system host-name r1'])
        const answer = 'Apply this:\n\n```text\nset system host-name r1\n```'
        expect(withUnappliedConfigNote(answer, unapplied)).toBe(answer)
    })

    it('leaves the answer alone when nothing was blocked', () => {
        expect(withUnappliedConfigNote('Done.', new Set())).toBe('Done.')
    })

    it('drops lines a later propose_config_change took', () => {
        const unapplied = new Set<string>()
        trackUnappliedConfig(unapplied, { toolName: 'run_terminal_command', args: {} }, blocked)
        trackUnappliedConfig(unapplied, { toolName: 'propose_config_change', args: { lines: ['set policy-options prefix-list NEXTERM-TEST 192.0.2.0/24'] } }, { ok: true })
        expect([...unapplied]).toEqual([])
    })

    it('keeps them when propose_config_change was refused', () => {
        const unapplied = new Set<string>()
        trackUnappliedConfig(unapplied, { toolName: 'propose_config_change', args: { lines: ['set a'] } }, { ok: false, data: { unappliedConfig: ['set a'] } })
        expect([...unapplied]).toEqual(['set a'])
    })

    it('reads lines from a list or from one string', () => {
        expect(configLines(['  set a ', '', 7, 'set b'])).toEqual(['set a', 'set b'])
        expect(configLines('set a\r\n\nset b')).toEqual(['set a', 'set b'])
        expect(configLines(undefined)).toEqual([])
        // llama3.1:8b sent the planned lines as one string holding a list.
        expect(configLines('["set policy-options policy-statement UNDERLAY-EXPORT term loopback then accept", "set protocols bgp group UNDERLAY type external"]'))
            .toEqual(['set policy-options policy-statement UNDERLAY-EXPORT term loopback then accept', 'set protocols bgp group UNDERLAY type external'])
        expect(configLines(["['set a', 'set b']"])).toEqual(['set a', 'set b'])
    })
})

describe('asksAboutDeviceState', () => {
    it('is true for health and troubleshooting questions', () => {
        for (const text of [
            'What\'s wrong on these switches',
            'what is wrong with spine1?',
            'Check the health of these 4 switches now: links, BGP, alarms, routes',
            'Any alarms on leaf2?',
            'is BGP up on all of them',
            'Why is et-0/0/1 down?',
            'check the links',
            'BGP is flapping between leaf1 and spine1',
            'troubleshoot the uplink',
            'status of the uplinks',
        ]) {
            expect([text, asksAboutDeviceState(text)]).toEqual([text, true])
        }
    })

    it('is false for other requests', () => {
        for (const text of [
            'How are these switches connected',
            'Configure the underlay',
            'Write a python script that checks the links',
            'How do I check BGP on Junos?',
            'Explain why a BGP session goes down',
            'show me the interface config',
        ]) {
            expect([text, asksAboutDeviceState(text)]).toEqual([text, false])
        }
    })
})

describe('namesDeviceTool', () => {
    it('finds a device tool named in a reply', () => {
        expect(namesDeviceTool('There are no issues reported by the check_network_health tool.')).toBe(true)
        expect(namesDeviceTool('All links are up.')).toBe(false)
    })
})

describe('withNothingCheckedNote', () => {
    const nothing = { tried: 0, read: 0 }

    it('notes a state answer with nothing run on the devices', () => {
        expect(withNothingCheckedNote('The BGP session is established.', nothing, true))
            .toBe(`The BGP session is established.\n\n_${NOTHING_CHECKED_NOTE}_`)
    })

    it('leaves it alone when something was run or read, the question is about something else, or the reply asks back', () => {
        expect(withNothingCheckedNote('All up.', { tried: 2, read: 2 }, true)).toBe('All up.')
        expect(withNothingCheckedNote('All up.', { tried: 0, read: 1 }, true)).toBe('All up.')
        expect(withNothingCheckedNote('Here is the script.', nothing, false)).toBe('Here is the script.')
        expect(withNothingCheckedNote('Which switch do you mean?', nothing, true)).toBe('Which switch do you mean?')
    })
})

describe('asksToConfigure', () => {
    it('is true for a change to make', () => {
        for (const text of ['Bring up the underlay between these switches using LLDP', 'configure BGP on these links', 'apply it', 'Set up eBGP between the spine and leaves']) {
            expect([text, asksToConfigure(text)]).toEqual([text, true])
        }
    })

    it('is false for a plan only, or a question', () => {
        for (const text of ['Plan the underlay but don\'t apply it', 'Show me the plan to bring up the underlay', 'just plan the underlay', 'dry run: configure BGP', 'How are these switches connected', "What's wrong on these switches"]) {
            expect([text, asksToConfigure(text)]).toEqual([text, false])
        }
    })
})

describe('asksToWriteCode', () => {
    it('matches requests for a script or code', () => {
        for (const text of ['write a script to flap the link', 'Give me a Python script that checks BGP on all switches', 'create an Ansible playbook for the underlay', 'can you generate code to back up the configs']) {
            expect([text, asksToWriteCode(text)]).toEqual([text, true])
        }
    })

    it('leaves out other requests', () => {
        for (const text of ['flap the link on leaf-1', "what's wrong on these switches", 'write down the BGP neighbors', 'bring up the underlay']) {
            expect([text, asksToWriteCode(text)]).toEqual([text, false])
        }
    })
})

describe('withNothingChangedNote', () => {
    it('says nothing was changed when every change failed (llama3.1:8b said "now removed")', () => {
        const answer = 'The BGP underlay on the san switches is now removed.'
        expect(withNothingChangedNote(answer, { shown: 0, failed: 3 })).toBe(`${answer}\n\n${NOTHING_CHANGED_NOTE}`)
    })

    it('leaves the answer when a change was shown, none was tried, or the answer says it failed', () => {
        expect(withNothingChangedNote('Removed.', { shown: 1, failed: 2 })).toBe('Removed.')
        expect(withNothingChangedNote('All good.', undefined)).toBe('All good.')
        expect(withNothingChangedNote('All good.', { shown: 0, failed: 0 })).toBe('All good.')
        expect(withNothingChangedNote('The change failed: no plan.', { shown: 0, failed: 1 })).toBe('The change failed: no plan.')
    })
})

describe('stillPendingNote', () => {
    it('names the devices still waiting, once each', () => {
        expect(stillPendingNote(['sw-b', 'sw-c', 'sw-b'])).toBe(' Still committed but not confirmed: sw-b, sw-c. Check each, then call confirm_config_change (or rollback_config_change) for each before you answer.')
        expect(stillPendingNote(['sw-b'])).toContain('Check it, then')
        expect(stillPendingNote([])).toBe('')
    })
})

describe('asksToRemove', () => {
    it('takes requests to take configuration out again', () => {
        for (const text of [
            'remove the bgp underlay from the lab switches',
            'also remove it from the other two and delete the export policy on all three',
            'tear the underlay down',
            'clean up the config you added',
            'get rid of the BGP group',
            'take it off lab-leaf-2',
        ]) {
            expect([text, asksToRemove(text)]).toEqual([text, true])
        }
    })

    it('leaves other requests and plan-only asks', () => {
        for (const text of ['bring up the ebgp underlay', 'what is wrong on these switches', 'show me the plan to remove it', 'is BGP up?']) {
            expect([text, asksToRemove(text)]).toEqual([text, false])
        }
    })
})

describe('claims about devices nothing ran on', () => {
    const devices = ['lab-spine-1', 'lab-leaf-1', 'lab-leaf-2']
    // From a real run (names changed): the change was on lab-spine-1 only.
    const answer = 'The configuration change on lab-leaf-1 is still rolling back by itself. The device has minor chassis and system alarms, and BGP is not running.'

    it('names a device the answer describes that no tool touched', () => {
        expect(devicesClaimedWithoutRun(answer, devices, new Set(['lab-spine-1']))).toEqual(['lab-leaf-1'])
        expect(withUntouchedDevicesNote(answer, devices, new Set(['lab-spine-1']))).toBe(`${answer}\n\n_Nothing was run on lab-leaf-1 for this answer, so what it says about it isn't from this run. Ask again to check it._`)
    })

    it('leaves devices that were touched, questions, and mentions with no claim', () => {
        expect(devicesClaimedWithoutRun(answer, devices, new Set(['lab-leaf-1']))).toEqual([])
        expect(devicesClaimedWithoutRun('Removed on lab-spine-1. Should I remove it from lab-leaf-1 and lab-leaf-2 too?', devices, new Set(['lab-spine-1']))).toEqual([])
        expect(devicesClaimedWithoutRun('lab-leaf-2 is the next one in the list.', devices, new Set())).toEqual([])
    })

    it('matches whole device names only', () => {
        expect(devicesClaimedWithoutRun('lab-leaf-10 is down.', devices, new Set())).toEqual([])
        expect(devicesClaimedWithoutRun('LAB-LEAF-2 still has the BGP group.', devices, new Set())).toEqual(['lab-leaf-2'])
    })
})

describe('answers after changes that changed nothing', () => {
    it('notes a "removed" answer when every change came back with nothing to change', () => {
        const answer = 'The eBGP underlay has been successfully removed from lab-spine-1.'
        expect(withNothingChangedNote(answer, { shown: 1, failed: 0, unchanged: 1 })).toBe(`${answer}\n\n${NO_CHANGE_NEEDED_NOTE}`)
        expect(withNothingChangedNote(answer, { shown: 1, failed: 2, unchanged: 1 })).toBe(`${answer}\n\n${NO_CHANGE_NEEDED_NOTE}`)
    })

    it('leaves answers that say so, and runs where a change went through', () => {
        expect(withNothingChangedNote('lab-spine-1 already has this configuration.', { shown: 1, failed: 0, unchanged: 1 })).toBe('lab-spine-1 already has this configuration.')
        expect(withNothingChangedNote('The delete lines matched nothing on lab-leaf-1.', { shown: 1, failed: 0, unchanged: 1 })).toBe('The delete lines matched nothing on lab-leaf-1.')
        expect(withNothingChangedNote('Removed from lab-spine-1.', { shown: 2, failed: 0, unchanged: 1 })).toBe('Removed from lab-spine-1.')
    })
})
