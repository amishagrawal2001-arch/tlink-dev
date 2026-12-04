import {
    AGENT_PLAN_MAX_STEPS,
    describeAgentToolCall,
    describeRunOutcome,
    isClosingPlanUpdate,
    normalizeAgentTrail,
    normalizePlanSteps,
    summarizeAgentSteps,
    trimMiddle,
} from '../src/utils/agentProgress'

describe('normalizePlanSteps', () => {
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
    it('summarizes each status', () => {
        expect(describeRunOutcome('done', 'a\nb\nc')).toBe('3 lines')
        expect(describeRunOutcome('done', '')).toBe('no output')
        expect(describeRunOutcome('timeout', 'partial')).toMatch(/still running after 30 s \(partial: 1 line\)/)
        expect(describeRunOutcome('disconnected', '')).toBe('disconnected')
        expect(describeRunOutcome('stopped', '')).toBe('stopped waiting; the command may still be running there')
        expect(describeRunOutcome('timeout', '')).toMatch(/terminal is busy until it ends or the user interrupts it$/)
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
