/**
 * What an agent run shows while it works and keeps afterwards: the model's
 * plan (from the update_plan tool) and one line per tool call.
 */

export type AgentPlanStatus = 'pending' | 'in_progress' | 'done'
export type AgentStepStatus = 'running' | 'done' | 'failed'
export type AgentRunStatus = 'done' | 'timeout' | 'failed' | 'stopped' | 'disconnected'

export interface AgentPlanStep {
    step: string
    status: AgentPlanStatus
}

export interface AgentTrailStep {
    /** e.g. "Run on 3 terminals:" */
    text: string
    /** A command, shown as code after the text. */
    code?: string
    status: AgentStepStatus
    /** Short outcome, e.g. "core-r1: 42 lines". */
    detail?: string
}

/**
 * Something the user can act on, shown under the answer. Today: an MCP
 * server whose login a device refused (see mcp/loginHints.ts).
 */
export interface AgentTrailHint {
    kind: 'mcp-login'
    /** The MCP server's name in Settings → MCP. */
    server: string
    device: string
    text: string
    /** The device's address, to find its terminal tab. */
    host?: string
    /** Device CLI lines that fix it, for Copy / type into its terminal. */
    commands?: string[]
}

export interface AgentTrail {
    plan: AgentPlanStep[]
    steps: AgentTrailStep[]
    hints?: AgentTrailHint[]
}

export const AGENT_TRAIL_MAX_HINTS = 10

export const AGENT_PLAN_MAX_STEPS = 8
const PLAN_STEP_MAX_CHARS = 140
const STEP_CODE_MAX_CHARS = 90
const STEP_DETAIL_MAX_CHARS = 200

function isRecord (value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

function clip (text: string, max: number): string {
    const single = text.replace(/\s+/g, ' ').trim()
    return single.length > max ? `${single.slice(0, max - 1)}…` : single
}

function planStatus (value: unknown): AgentPlanStatus {
    const status = typeof value === 'string' ? value.toLowerCase().replace(/[\s-]+/g, '_') : ''
    if (status === 'done' || status === 'completed' || status === 'complete') {
        return 'done'
    }
    if (status === 'in_progress' || status === 'active' || status === 'running' || status === 'current') {
        return 'in_progress'
    }
    return 'pending'
}

/**
 * The update_plan tool's `steps` argument as a plan, or null when it holds
 * no usable step. Accepts plain strings and loose status spellings, since
 * small local models vary.
 */
export function normalizePlanSteps (raw: unknown): AgentPlanStep[] | null {
    if (!Array.isArray(raw)) {
        return null
    }
    const steps: AgentPlanStep[] = []
    for (const item of raw) {
        const text = typeof item === 'string' ? item : isRecord(item) && typeof item.step === 'string' ? item.step : ''
        const step = clip(text, PLAN_STEP_MAX_CHARS)
        if (step && steps.length < AGENT_PLAN_MAX_STEPS) {
            steps.push({ step, status: planStatus(isRecord(item) ? item.status : undefined) })
        }
    }
    return steps.length ? steps : null
}

function stringArg (args: Record<string, unknown>, ...keys: string[]): string {
    for (const key of keys) {
        const value = args[key]
        if (typeof value === 'string' && value.trim()) {
            return value.trim()
        }
    }
    return ''
}

/** How a tool call is listed in the trail; null for calls that aren't shown. */
export function describeAgentToolCall (name: string, args: Record<string, unknown>): { text: string, code?: string } | null {
    const command = clip(stringArg(args, 'command'), STEP_CODE_MAX_CHARS)
    switch (name) {
        case 'update_plan':
        case 'task_complete':
            return null
        case 'list_terminal_targets':
            return { text: 'List terminals' }
        case 'select_terminal_target':
            return { text: `Select terminal ${stringArg(args, 'targetId', 'target', 'targetTitle') || '(unnamed)'}` }
        case 'get_terminal_output':
            return { text: 'Read terminal output' }
        case 'run_terminal_command':
            return { text: 'Run', code: command }
        case 'run_on_terminals': {
            const targets = Array.isArray(args.targets) ? args.targets.filter((t): t is string => typeof t === 'string') : []
            const all = targets.length === 1 && /^(all|\*)$/i.test(targets[0].trim())
            const where = all ? 'all terminals' : `${targets.length} terminal${targets.length === 1 ? '' : 's'}`
            return { text: `Run on ${where}:`, code: command }
        }
        case 'open_connection':
            // Never show the password argument.
            return { text: `Connect to ${stringArg(args, 'target', 'host') || 'host'}` }
        case 'disconnect_connection':
            return { text: args.all === true ? 'Disconnect all sessions' : `Disconnect ${stringArg(args, 'target') || 'active session'}` }
        default: {
            // mcp__<server>__<tool>: a tool from one of the user's MCP servers.
            const mcp = /^mcp__([^_].*?)__(.+)$/.exec(name)
            if (mcp) {
                return { text: `MCP ${mcp[1]}: ${mcp[2]}` }
            }
            return { text: `Call ${name || 'tool'}` }
        }
    }
}

/**
 * A turn that only marks the plan finished and writes the answer is the
 * end of the run: asking the model again just to acknowledge the plan
 * would cost a full round. (A plan call next to an intro line, or with
 * steps left, is the start of the work, not the end.)
 */
export function isClosingPlanUpdate (toolNames: string[], text: string, plan: AgentPlanStep[]): boolean {
    return toolNames.length > 0
        && toolNames.every(name => name === 'update_plan')
        && text.trim().length > 0
        && plan.length > 0
        && plan.every(step => step.status === 'done')
}

export function stepDetail (message: string): string {
    return clip(message, STEP_DETAIL_MAX_CHARS)
}

/** Keep the start and the end of long output; the middle goes first. */
export function trimMiddle (text: string, max: number): string {
    if (text.length <= max) {
        return text
    }
    const head = Math.floor(max * 0.4)
    const tail = max - head
    return `${text.slice(0, head)}\n… [${text.length - max} characters omitted] …\n${text.slice(-tail)}`
}

/** One terminal's outcome, e.g. "42 lines" or "timed out (partial output)". */
export function describeRunOutcome (status: AgentRunStatus, output: string): string {
    const lines = output.trim() ? output.trim().split(/\r?\n/).length : 0
    const size = lines ? `${lines} line${lines === 1 ? '' : 's'}` : 'no output'
    switch (status) {
        case 'done':
            return size
        // Nothing interrupts the command: the terminal stays busy, and a next
        // command sent there would be typed into this one.
        case 'timeout':
            return `still running after 30 s (${lines ? `partial: ${size}` : 'no output yet'}); that terminal is busy until it ends or the user interrupts it`
        case 'failed':
            return 'could not send the command'
        case 'stopped':
            return 'stopped waiting; the command may still be running there'
        case 'disconnected':
            return 'disconnected'
        default:
            return size
    }
}

/** Header for the collapsible step list. */
export function summarizeAgentSteps (trail: AgentTrail, running: boolean): string {
    const total = trail.steps.length
    const failed = trail.steps.filter(step => step.status === 'failed').length
    const count = `${total} step${total === 1 ? '' : 's'}`
    if (running) {
        return `Working… ${count}`
    }
    return failed ? `${count}, ${failed} failed` : count
}

/** A persisted trail, validated; steps left "running" (app closed mid-run) count as failed. */
function normalizeTrailHints (raw: unknown): AgentTrailHint[] {
    const hints: AgentTrailHint[] = []
    for (const item of Array.isArray(raw) ? raw : []) {
        if (hints.length >= AGENT_TRAIL_MAX_HINTS) {
            break
        }
        if (!isRecord(item) || item.kind !== 'mcp-login' || typeof item.server !== 'string' || typeof item.device !== 'string' || typeof item.text !== 'string') {
            continue
        }
        const commands = Array.isArray(item.commands) && item.commands.every(line => typeof line === 'string') ? item.commands as string[] : undefined
        hints.push({
            kind: 'mcp-login',
            server: item.server,
            device: item.device,
            text: item.text,
            ...typeof item.host === 'string' && item.host ? { host: item.host } : {},
            ...commands?.length ? { commands } : {},
        })
    }
    return hints
}

export function normalizeAgentTrail (raw: unknown): AgentTrail | undefined {
    if (!isRecord(raw)) {
        return undefined
    }
    const plan = normalizePlanSteps(raw.plan) ?? []
    const steps: AgentTrailStep[] = []
    for (const item of Array.isArray(raw.steps) ? raw.steps : []) {
        if (isRecord(item) && typeof item.text === 'string') {
            steps.push({
                text: item.text,
                ...typeof item.code === 'string' && item.code ? { code: item.code } : {},
                status: item.status === 'done' ? 'done' : 'failed',
                ...typeof item.detail === 'string' && item.detail ? { detail: item.detail } : {},
            })
        }
    }
    const hints = normalizeTrailHints(raw.hints)
    return plan.length || steps.length || hints.length ? { plan, steps, ...hints.length ? { hints } : {} } : undefined
}

/** Add or replace (same server and device) a hint on the trail. */
export function addTrailHint (trail: AgentTrail, hint: AgentTrailHint): void {
    const hints = (trail.hints ?? []).filter(item => item.server !== hint.server || item.device !== hint.device)
    trail.hints = [...hints, hint].slice(-AGENT_TRAIL_MAX_HINTS)
}
