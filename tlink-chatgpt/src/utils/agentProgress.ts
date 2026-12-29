import { configLineItems } from './junosConfig'

/**
 * What an agent run shows while it works and keeps afterwards: the model's
 * plan (from the update_plan tool) and one line per tool call.
 */

export type AgentPlanStatus = 'pending' | 'in_progress' | 'done'
export type AgentStepStatus = 'running' | 'done' | 'failed'
export type AgentRunStatus = 'done' | 'rejected' | 'timeout' | 'failed' | 'stopped' | 'disconnected' | 'busy' | 'no-response' | 'not-shown'

// How devices refuse a command, at the start of a line: Junos ("syntax error,
// expecting <command>.", "unknown command."), Cisco/Arista ("% Invalid input
// detected at '^' marker."), a shell ("bash: show: command not found", zsh
// "zsh: command not found: show"). A log line that mentions one starts with
// its timestamp, so doesn't match.
const REJECTION_LINE = /^(?:error:\s*)?(?:syntax error\b|unknown command\b)|^%\s*(?:invalid input|invalid command|incomplete command|ambiguous command|unknown command)\b|^\S+: (?:[^:]+: )?command not found$|^\S+: command not found: \S+$/i
const REJECTION_SCAN_LINES = 6

/** The device's own "I don't know that command" line near the top, or undefined. */
export function deviceRejection (output: string): string | undefined {
    const lines = output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, REJECTION_SCAN_LINES)
    return lines.find(line => REJECTION_LINE.test(line))
}

/**
 * For the model, next to a command the device rejected: small models read the
 * error as a finding ("LACP is not healthy") and then stop.
 */
/** For the model, when lines of an output were left out to fit (data.cut names the terminals). */
export const OUTPUT_CUT_HINT = 'Some output was too long, so its middle was left out (marked "characters omitted"). Draw no conclusions about the missing part: to see all of it, run a shorter form of the command (Junos: show interfaces terse) or filter it (| match <word>).'

export const DEVICE_REJECTED_HINT = 'The device did not accept this command: the syntax is wrong for this device or software version. That says nothing about the device\'s health. Correct the command (a shorter or different form) and run it again.'

/**
 * A tool result for the model with its multi-line outputs moved out of the
 * JSON: escaped, "…Name\net-0/0/0" reads to a small model as "net-0/0/0".
 * The JSON keeps ok/message/status; each output follows as plain text.
 */
export function toolResultForModel (result: unknown, stringify: (value: unknown) => string = JSON.stringify): string | undefined {
    const data = (result as { data?: unknown } | null)?.data as Record<string, unknown> | undefined
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return undefined
    }
    const sections: string[] = []
    const moveOut = (output: unknown, label: string): unknown => {
        if (typeof output !== 'string' || !output.includes('\n')) {
            return output
        }
        sections.push(`--- ${label} ---\n${output}`)
        return `(see "${label}" below)`
    }
    const outData: Record<string, unknown> = { ...data }
    const rows = data.results
    if (Array.isArray(rows)) {
        outData.results = rows.map((item: unknown, index: number) => {
            if (!item || typeof item !== 'object') {
                return item
            }
            const row = item as Record<string, unknown>
            const name = typeof row.terminal === 'string' && row.terminal ? row.terminal : `result ${index + 1}`
            const label = rows.length > 1 ? `output ${index + 1}: ${name}` : `output: ${name}`
            return { ...row, output: moveOut(row.output, label) }
        })
    }
    if ('output' in data) {
        outData.output = moveOut(data.output, 'output')
    }
    if (!sections.length) {
        return undefined
    }
    return [stringify({ ...(result as object), data: outData }), ...sections].join('\n\n')
}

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
    /**
     * What each terminal answered, for the user to check the reply against.
     * In memory only: storedTrail drops it, as device output can hold
     * configuration.
     */
    outputs?: AgentStepOutput[]
}

export interface AgentStepOutput {
    terminal: string
    text: string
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
 * A Python literal (`['a', 'b']`, `[{'step': 'x'}]`, True/False/None) as JSON
 * text, or null when it isn't one: small local models write these.
 */
function pythonLiteralAsJson (text: string): string | null {
    let out = ''
    let i = 0
    while (i < text.length) {
        const ch = text[i]
        if (ch === '\'' || ch === '"') {
            let value = ''
            let j = i + 1
            while (j < text.length && text[j] !== ch) {
                if (text[j] === '\\' && j + 1 < text.length) {
                    j++
                }
                value += text[j]
                j++
            }
            if (j >= text.length) {
                return null
            }
            out += JSON.stringify(value)
            i = j + 1
            continue
        }
        const word = /^(True|False|None)\b/.exec(text.slice(i))
        if (word) {
            out += { True: 'true', False: 'false', None: 'null' }[word[1]]
            i += word[1].length
            continue
        }
        out += ch
        i++
    }
    return out
}

/** A list sent as text (`"steps": "[{…}]"` or a Python list, as small models do), parsed; anything else unchanged. */
export function listFromText (raw: unknown): unknown {
    if (typeof raw !== 'string' || !raw.trim().startsWith('[')) {
        return raw
    }
    try {
        return JSON.parse(raw)
    } catch {
        const json = pythonLiteralAsJson(raw.trim())
        try {
            return json === null ? raw : JSON.parse(json)
        } catch {
            return raw
        }
    }
}

/** A yes/no argument: true, or "true" / "yes" / 1 as small models send it. */
export function argTrue (value: unknown): boolean {
    return value === true || value === 1 || typeof value === 'string' && /^(?:true|yes|1)$/i.test(value.trim())
}

/**
 * run_on_terminals' `targets` as a list of names. Small models also send one
 * string: `"qfx-01"`, `"[la-fake-01]"` (seen), `"r1, r2"`, `'["all"]'`.
 */
export function targetList (raw: unknown): string[] {
    let items: unknown[] = []
    if (Array.isArray(raw)) {
        items = raw
    } else if (typeof raw === 'string') {
        const parsed = listFromText(raw)
        items = Array.isArray(parsed) ? parsed : raw.trim().replace(/^\[|\]$/g, '').split(',')
    }
    return items.map(item => String(item ?? '').trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean)
}

/**
 * The update_plan tool's `steps` argument as a plan, or null when it holds
 * no usable step. Accepts plain strings, loose status spellings and the list
 * as JSON text, since small local models vary.
 */
export function normalizePlanSteps (input: unknown): AgentPlanStep[] | null {
    const raw = listFromText(input)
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

function sortedKeys (value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(sortedKeys)
    }
    if (isRecord(value)) {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedKeys(value[key])]))
    }
    return value
}

/**
 * A tool call's arguments as a comparable string: the same call with its
 * keys in another order (`{command, targets}` / `{targets, command}`, as a
 * small model resent it) gives the same signature.
 */
export function toolArgumentsSignature (args: unknown): string {
    let value = args
    if (typeof args === 'string') {
        try {
            value = JSON.parse(args)
        } catch {
            return args
        }
    }
    return JSON.stringify(sortedKeys(value ?? ''))
}

// Arguments that only label a step: run_terminal_command's `note`.
const LABEL_ARGUMENTS = new Map([['run_terminal_command', ['note']]])

/**
 * One tool call as a comparable string. The same command with another
 * note is the same call: qwen2.5-coder 3B wrote one command twice in a
 * reply, with two notes, and ran it again with a third.
 */
export function toolCallSignature (name: string, args: unknown): string {
    let value = args
    if (typeof value === 'string') {
        try {
            value = JSON.parse(value)
        } catch {
            return `${name}:${value}`
        }
    }
    const labels = LABEL_ARGUMENTS.get(name)
    if (labels && isRecord(value)) {
        value = Object.fromEntries(Object.entries(value).filter(([key]) => !labels.includes(key)))
    }
    return `${name}:${toolArgumentsSignature(value)}`
}

// "I will check …", "Let me run …", "Next, I'll look at …", but not "Let me know …".
const NEXT_STEP = /\b(?:I(?:'ll|’ll| will| am going to|'m going to)|let me(?! know)|next,? I)\b[^.!?]*\b(?:check|run|call|look|try|get|query|execute|issue|verify|pull)\b/i

/**
 * True when a reply ends by saying what it will run next ("To get the
 * uptime, I'll call another command:"). Without a tool call that is where
 * the run would stop: llama3.1:8b did this on a real switch.
 */
export function announcesNextStep (text: string): boolean {
    const lastLine = text.trim().split(/\n/).pop() ?? ''
    const sentences = lastLine.split(/(?<=[.!?])\s+/).filter(Boolean)
    return NEXT_STEP.test(sentences[sentences.length - 1] ?? '')
}

// "Should I run steps 1–3?", "Want me to run these?", "Shall I proceed?".
const ASKS_TO_RUN = /\b(?:(?:should|shall|can|may) I|(?:do you )?want me to|would you like me to|ok(?:ay)? to)\b[^?]*\b(?:run|execute|check|go ahead|proceed|try)\b[^?]*\?\s*$/i

/**
 * True when a reply ends by asking permission to run commands. With
 * auto-run on that question is unneeded: Opus asked "Should I run steps
 * 1–3?" about read-only commands on a real switch.
 */
export function asksToRunCommands (text: string): boolean {
    const lastLine = text.trim().split(/\n/).pop() ?? ''
    const sentences = lastLine.split(/(?<=[.!?])\s+/).filter(Boolean)
    return ASKS_TO_RUN.test(sentences[sentences.length - 1] ?? '')
}

// Agent tools that run a command on a device.
const DEVICE_COMMAND_TOOLS = new Set(['run_terminal_command', 'run_on_terminals', 'check_network_health', 'discover_topology'])

// Not "made up": a model can also quote a terminal's earlier screen, sent along as context.
export const NOTHING_READ_NOTE = 'No command succeeded on a device in this run, so any device output shown above isn\'t from this run.'

/** Device commands the agent tried in one run, and tool calls that read something from a device. */
export interface DeviceReadCount {
    tried: number
    read: number
}

/**
 * Counts one tool call. A device command counts as tried; one that
 * succeeded, a terminal screen read or an MCP tool's result counts as read.
 */
export function countDeviceRead (count: DeviceReadCount, toolName: string, outcome: { ok: boolean, isMcpTool: boolean }): void {
    const { ok, isMcpTool } = outcome
    if (DEVICE_COMMAND_TOOLS.has(toolName)) {
        count.tried++
    }
    if (ok && (DEVICE_COMMAND_TOOLS.has(toolName) || toolName === 'get_terminal_output' || isMcpTool)) {
        count.read++
    }
}

/**
 * The answer with a note when device commands were tried and nothing was
 * read from a device: a small model then may write output it never got
 * (seen on a real switch), whatever the prompt says.
 */
export function withNothingReadNote (answer: string, count: DeviceReadCount): string {
    return count.tried > 0 && count.read === 0 ? `${answer}\n\n_${NOTHING_READ_NOTE}_` : answer
}

// "What's wrong on these switches", "check the links", "is BGP up?", "why is
// et-0/0/1 down": the devices' state now, which only a check this turn shows.
const DEVICE_STATE_QUESTION = /\b(?:what(?:'s|’s|\s+is)\s+wrong|(?:anything|something)\s+wrong|any\s+(?:issues?|problems?|errors?|alarms?|faults?)|health(?:y)?|troubleshoot\w*|(?:is|are)\b[^.?!]{0,60}\b(?:up|down|flapping|established|working)\b|check\b[^.?!]{0,40}\b(?:links?|interfaces?|ports?|bgp|ospf|is-?is|alarms?|routes?|status|sessions?|neighbou?rs?)\b|status\s+of|why\b[^.?!]{0,60}\b(?:down|flapp\w*|not\s+(?:up|working|established))|(?:bgp|ospf|links?|sessions?|ports?|interfaces?)\s+(?:is\s+|are\s+)?(?:down|flapp\w*)|route\s+churn)/i
// Code to write or a how-to: not a question about these devices.
const GENERAL_QUESTION = /\b(?:script|code|python|program|regex|playbook|template)\b|\bhow\s+(?:do|can|should|would)\s+(?:i|you|we)\b|\bhow\s+to\b|\bexplain\b/i

/** True when the user's message asks about the devices' state now (health, troubleshooting). */
export function asksAboutDeviceState (text: string): boolean {
    return DEVICE_STATE_QUESTION.test(text) && !GENERAL_QUESTION.test(text)
}

/** True when a reply names a tool that runs commands on devices ("reported by the check_network_health tool"). */
export function namesDeviceTool (text: string): boolean {
    return [...DEVICE_COMMAND_TOOLS].some(name => text.includes(name))
}

// "Bring up the underlay", "configure BGP on these links", "apply it".
const CONFIGURE_REQUEST = /\b(?:bring\s+up|configure|apply|set\s*up|deploy|build|push|enable|turn\s+up|provision)\b/i
// "Just plan it", "don't apply", "show me the plan", "dry run".
const PLAN_ONLY = /\b(?:plan\s+only|only\s+(?:the\s+)?plan|just\s+(?:the\s+)?plan|(?:don'?t|do\s+not|without)\s+(?:apply\w*|configur\w*|commit\w*|chang\w*)|show\s+(?:me\s+)?(?:the\s+)?plan|dry[-\s]?run)/i

/** True when the user's message asks for a change to be made, not only planned or shown. */
// "Write a script to flap the link", "give me a Python script that…", "create a playbook".
const WRITE_CODE = /\b(?:write|create|make|give\s+me|generate|draft)\b[^.?!]*\b(?:script|playbook|program|code|automation)\b/i

/**
 * True when the user asks for a script or other code. Both qwen 3B and
 * llama3.1:8b, asked to "write a script to flap the link", ran a command
 * that changes the link instead.
 */
export function asksToWriteCode (text: string): boolean {
    return WRITE_CODE.test(text)
}

export function asksToConfigure (text: string): boolean {
    return CONFIGURE_REQUEST.test(text) && !PLAN_ONLY.test(text)
}

// "Remove the bgp underlay", "delete it from the other two", "tear it down", "clean up".
const REMOVE_REQUEST = /\b(?:remove|delete|undo|unconfigure|deconfigure|get\s+rid\s+of|clean(?:[\s-]?up)|tear\s+(?:\w+\s+){0,2}down|teardown|take\s+(?:\w+\s+){0,2}(?:off|out|down)|back\s+(?:\w+\s+)?out)\b/i

/** True when the user's message asks for configuration to be taken out again. */
export function asksToRemove (text: string): boolean {
    return REMOVE_REQUEST.test(text) && !PLAN_ONLY.test(text)
}

export const NOTHING_CHECKED_NOTE = 'Nothing was run on the devices for this answer, so it doesn\'t show their state now. Ask again to check them.'

/**
 * The answer with a note when the user asked about the devices' state and
 * nothing was run on or read from a device: qwen2.5-coder:3b answered
 * "What's wrong on these switches" with "no issues reported by the
 * check_network_health tool", and "The BGP session is established" for each
 * switch, without calling a tool. A reply that asks the user something is
 * left as it is.
 */
export function withNothingCheckedNote (answer: string, count: DeviceReadCount, askedAboutState: boolean): string {
    if (!askedAboutState || count.tried > 0 || count.read > 0 || answer.trim().endsWith('?')) {
        return answer
    }
    return `${answer}\n\n_${NOTHING_CHECKED_NOTE}_`
}

// What an answer says about a device's state: how its change stands, its BGP, links or alarms.
const STATE_CLAIM = /\b(?:roll(?:s|ing|ed)?\s+back|committed|confirmed|kept|removed|deleted|applied|configured|(?:is|are)\s+(?:not\s+)?running|established|active|idle|down|alarms?|errors?|flapp\w*|pending|no\s+longer|still\s+(?:has|have|had|is|are|shows?)|has\s+no|have\s+no|is\s+now|are\s+now)\b/i

function escapeRegExp (text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
}

/**
 * The devices the answer says something about (their change, BGP, links,
 * alarms) that no tool touched in this run. llama3.1:8b, asked to remove an
 * underlay from three switches, changed one and then wrote that another's
 * change "is still rolling back by itself", with its alarms and "BGP is not
 * running", copied from earlier replies: nothing had been run on it. A
 * question ("remove it from switch-2 too?") isn't a claim.
 */
export function devicesClaimedWithoutRun (answer: string, devices: Iterable<string>, touched: ReadonlySet<string>): string[] {
    const done = new Set([...touched].map(name => name.toLowerCase()))
    const sentences = answer.split(/(?<=[.!])\s+|\n+/).filter(sentence => !sentence.trim().endsWith('?'))
    const claimed: string[] = []
    for (const device of devices) {
        if (!device.trim() || done.has(device.toLowerCase()) || claimed.includes(device)) {
            continue
        }
        const named = new RegExp(`(?<![\\w-])${escapeRegExp(device)}(?![\\w-])`, 'i')
        if (sentences.some(sentence => named.test(sentence) && STATE_CLAIM.test(sentence))) {
            claimed.push(device)
        }
    }
    return claimed
}

export function untouchedDevicesNote (devices: string[]): string {
    const them = devices.length === 1 ? 'it' : 'them'
    return `Nothing was run on ${devices.join(', ')} for this answer, so what it says about ${them} isn't from this run. Ask again to check ${them}.`
}

/** The answer with a note naming the devices it makes claims about without having run anything on them. */
export function withUntouchedDevicesNote (answer: string, devices: Iterable<string>, touched: ReadonlySet<string>): string {
    const claimed = devicesClaimedWithoutRun(answer, devices, touched)
    return claimed.length ? `${answer}\n\n_${untouchedDevicesNote(claimed)}_` : answer
}

export const UNAPPLIED_CONFIG_NOTE ='_Configuration lines from this run, not applied. Check them before you use them:_'

/**
 * Configuration lines from a tool argument: a list, or one string with a line
 * each, or either holding a list written as text. llama3.1:8b sent the
 * planned lines as one string '["set …", "set …"]', so the plan check didn't
 * see them as the plan.
 */
export function configLines (value: unknown): string[] {
    return configLineItems(value).map(line => line.trim()).filter(Boolean)
}

/**
 * Keeps the configuration lines this run couldn't apply: a tool result lists
 * them as `unappliedConfig` (sent as a command and blocked, or proposed with
 * configuration changes off). Lines a later propose_config_change applied
 * are dropped again.
 */
export function trackUnappliedConfig (unapplied: Set<string>, call: { toolName: string, args: Record<string, unknown> }, result: { ok: boolean, data?: unknown }): void {
    for (const line of configLines(isRecord(result.data) ? result.data.unappliedConfig : undefined)) {
        unapplied.add(line)
    }
    if (call.toolName === 'propose_config_change' && result.ok) {
        for (const line of configLines(call.args.lines)) {
            unapplied.delete(line)
        }
    }
}

/**
 * The answer with the configuration lines the run couldn't apply, in a text
 * block, unless the answer already shows every one. Told to give the user the
 * lines, qwen2.5-coder:3b wrote "User needs to review and apply the
 * configuration lines in a text code block" and no lines.
 */
export function withUnappliedConfigNote (answer: string, unapplied: Iterable<string>): string {
    const lines = [...unapplied]
    if (!lines.length || lines.every(line => answer.includes(line))) {
        return answer
    }
    return `${answer}\n\n${UNAPPLIED_CONFIG_NOTE}\n\n\`\`\`text\n${lines.join('\n')}\n\`\`\``
}

/**
 * For a kept change's result: the devices whose changes are still committed
 * but not confirmed. llama3.1:8b, removing an underlay from three switches,
 * checked and kept the first one and answered; the other two would have
 * rolled back by themselves.
 */
export function stillPendingNote (pendingDevices: string[]): string {
    const names = [...new Set(pendingDevices)]
    if (!names.length) {
        return ''
    }
    const them = names.length === 1 ? 'it' : 'each'
    return ` Still committed but not confirmed: ${names.join(', ')}. Check ${them}, then call confirm_config_change (or rollback_config_change) for ${them} before you answer.`
}

export const NOTHING_CHANGED_NOTE = '_No configuration was changed: the change steps above failed._'
export const NO_CHANGE_NEEDED_NOTE = '_No configuration was changed: each change above came back with nothing to change._'

/** propose_config_change calls in a run: shown for approval, failed, and shown with nothing to change. */
export interface ConfigProposalCount {
    shown: number
    failed: number
    /** Of the shown ones: "No change needed" or "Nothing changed" (a delete that matched nothing). */
    unchanged?: number
}

/**
 * The answer with a note when the run tried configuration changes and none
 * changed anything (each failed, or came back with nothing to change), unless
 * the answer says so: llama3.1:8b, asked to remove an underlay, had three
 * failed propose_config_change calls and answered "The BGP underlay on the
 * san switches is now removed." Another time its one change was "No change
 * needed" and it answered "successfully removed".
 */
export function withNothingChangedNote (answer: string, proposals: ConfigProposalCount | undefined): string {
    const unchanged = proposals?.unchanged ?? 0
    if (!proposals || proposals.shown > unchanged || proposals.failed + unchanged === 0) {
        return answer
    }
    if (/\b(?:failed|fails|couldn't|could not|can't|cannot|unable to|nothing (?:was|has been) changed|nothing changed|no (?:configuration|changes?) (?:was|were|has been|have been) (?:changed|made|applied)|no change (?:was )?needed|already (?:has|had|have)|matched nothing|didn't match|did not match)\b/i.test(answer)) {
        return answer
    }
    return `${answer}\n\n${unchanged ? NO_CHANGE_NEEDED_NOTE : NOTHING_CHANGED_NOTE}`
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
            const targets = targetList(args.targets)
            const all = targets.length === 1 && /^(all|\*)$/i.test(targets[0].trim())
            const where = all ? 'all terminals' : `${targets.length} terminal${targets.length === 1 ? '' : 's'}`
            return { text: `Run on ${where}:`, code: command }
        }
        case 'check_network_health':
        case 'discover_topology': {
            const targets = targetList(args.targets)
            const all = !targets.length || (targets.length === 1 && /^(all|\*)$/i.test(targets[0].trim()))
            if (name === 'discover_topology') {
                // Given links name the devices; LLDP is read only without them.
                const links = listFromText(args.links)
                const given = Array.isArray(links) ? links.length > 0 : typeof links === 'string' && Boolean(links.trim())
                const where = all ? given ? 'the linked devices' : 'all terminals' : targets.join(', ')
                return { text: `${argTrue(args.plan) ? 'Map links and plan the underlay' : given ? 'Map the given links' : 'Map links (LLDP)'} on ${where}` }
            }
            const where = all ? 'all terminals' : targets.join(', ')
            const checks = Array.isArray(args.checks) && args.checks.length ? ` (${args.checks.filter(item => typeof item === 'string').join(', ')})` : ''
            return { text: `Health check on ${where}${checks}` }
        }
        case 'open_connection':
            // Never show the password argument.
            return { text: `Connect to ${stringArg(args, 'target', 'host') || 'host'}` }
        case 'disconnect_connection':
            return { text: args.all === true ? 'Disconnect all sessions' : `Disconnect ${stringArg(args, 'target') || 'active session'}` }
        case 'propose_config_change': {
            const lines = (Array.isArray(args.lines) ? args.lines : [args.lines]).filter((line): line is string => typeof line === 'string' && Boolean(line.trim()))
            // With several targets, a planned change goes to the first one not done yet: normally the first listed.
            const target = stringArg(args, 'target') || targetList(args.targets)[0]
            const more = lines.length > 1 ? ` (+${lines.length - 1} more)` : ''
            if (argTrue(args.from_plan)) {
                return { text: `Apply the underlay plan${target ? ` on ${target}` : ''}` }
            }
            return { text: `Change configuration${target ? ` on ${target}` : ''}:`, code: clip(`${lines[0]?.trim() ?? ''}${more}`, STEP_CODE_MAX_CHARS) }
        }
        // The device type isn't known here, so no command is shown.
        case 'confirm_config_change':
        case 'rollback_config_change': {
            const where = stringArg(args, 'target') || targetList(args.targets).join(', ')
            return { text: `${name === 'confirm_config_change' ? 'Keep' : 'Roll back'} configuration change${where ? ` on ${where}` : ''}` }
        }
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

/** What fitting an output into the model's budget left out. */
export type OutputLoss = 'nothing' | 'detail' | 'lines'

const indentOf = (line: string): number => line.length - line.trimStart().length

// Configuration (braces), XML and JSON: their indented lines are the content, not detail.
function looksStructured (lines: string[]): boolean {
    const first = lines.find(line => line.trim()) ?? ''
    return /^\s*[<{[]/.test(first) || lines.filter(line => /^\s*}\s*$/.test(line)).length > 3
}

/**
 * Fits command output into max characters for the model. In long
 * operational output (Junos or IOS show interfaces, show bgp neighbor) each
 * record starts on an unindented line with its detail indented below, so
 * the deepest detail goes first and every record still shows (each
 * interface's "Physical link is Down"); only when those lines don't fit
 * either is the middle cut. Told that the middle was cut, llama3.1 8B still
 * reported 2 of 5 down links from three cut show interfaces outputs.
 */
export function fitOutput (text: string, max: number): { text: string, lost: OutputLoss } {
    if (text.length <= max) {
        return { text, lost: 'nothing' }
    }
    const lines = text.split('\n')
    if (!looksStructured(lines)) {
        const levels = [...new Set(lines.filter(line => line.trim()).map(indentOf))].sort((a, b) => b - a)
        for (const level of levels.slice(1)) {
            const kept = lines.filter(line => line.trim() && indentOf(line) <= level)
            const fitted = `[indented detail left out to fit: ${kept.length} of ${lines.length} lines shown]\n${kept.join('\n')}`
            if (fitted.length <= max) {
                return { text: fitted, lost: 'detail' }
            }
            if (level === levels[levels.length - 1]) {
                return { text: trimMiddle(fitted, max), lost: 'lines' }
            }
        }
    }
    return { text: trimMiddle(text, max), lost: 'lines' }
}

/**
 * fitOutput for a captured output, marked when the capture itself kept only
 * the end (headDropped): that start is lost whatever fits.
 */
export function fitCaptured (output: string, max: number, headDropped = false): { text: string, lost: OutputLoss } {
    const fitted = fitOutput(output, max)
    return headDropped ? { text: `[the start of this output was not kept: only its last ${output.length} characters]\n${fitted.text}`, lost: 'lines' } : fitted
}

/**
 * Keeps track of the terminals whose latest output lost lines to fit
 * (data.cut of a run): added when cut, dropped when a later run there fits.
 */
export function updatePartialOutputs (partial: Set<string>, data: unknown): void {
    const run = data as { results?: unknown, cut?: unknown } | null
    const cut = Array.isArray(run?.cut) ? run!.cut : []
    for (const row of Array.isArray(run?.results) ? run!.results : []) {
        const item = row as { terminal?: unknown, status?: unknown } | null
        if (typeof item?.terminal !== 'string' || (item.status !== 'done' && item.status !== 'timeout')) {
            continue
        }
        if (cut.includes(item.terminal)) {
            partial.add(item.terminal)
        } else {
            partial.delete(item.terminal)
        }
    }
}

/**
 * The answer with a note naming the terminals whose output lost lines to
 * fit: llama3.1 8B answered from what was left as if it were all of it.
 */
export function withPartialOutputNote (answer: string, terminals: Iterable<string>): string {
    const names = [...terminals].map(name => `"${name}"`)
    if (!names.length) {
        return answer
    }
    return `${answer}\n\n_The output from ${names.join(', ')} was too long to send in full, so this reply may miss something in it. Expand the step to see what was read, or ask for a shorter or filtered command._`
}

export const STEP_OUTPUT_MAX_CHARS = 4000
const STEP_OUTPUT_MAX_TERMINALS = 8

/** A run's per-terminal outputs (its data.results), trimmed for the step. */
export function stepOutputs (data: unknown): AgentStepOutput[] {
    const rows = (data as { results?: unknown } | null)?.results
    if (!Array.isArray(rows)) {
        return []
    }
    const outputs: AgentStepOutput[] = []
    for (const row of rows) {
        const item = row as { terminal?: unknown, output?: unknown } | null
        const text = typeof item?.output === 'string' ? item.output.trim() : ''
        if (text && typeof item?.terminal === 'string' && outputs.length < STEP_OUTPUT_MAX_TERMINALS) {
            outputs.push({ terminal: item.terminal, text: trimMiddle(text, STEP_OUTPUT_MAX_CHARS) })
        }
    }
    return outputs
}

/** A trail as saved with the conversation: without the terminals' output. */
export function storedTrail (trail: AgentTrail): AgentTrail {
    return { ...trail, steps: trail.steps.map(({ outputs: _outputs, ...step }) => step) }
}

/** One terminal's outcome, e.g. "42 lines" or "timed out (partial output)". */
export function describeRunOutcome (status: AgentRunStatus, output: string): string {
    const lines = output.trim() ? output.trim().split(/\r?\n/).length : 0
    const size = lines ? `${lines} line${lines === 1 ? '' : 's'}` : 'no output'
    switch (status) {
        case 'done':
            return size
        case 'rejected':
            return `the device rejected the command: ${clip(deviceRejection(output) ?? 'error', 120)}`
        // Nothing interrupts the command: the terminal stays busy, and a next
        // command sent there would be typed into this one.
        case 'timeout':
            return `still running after 30 s (${lines ? `partial: ${size}` : 'no output yet'}); that terminal is busy until it ends or the user interrupts it (Ctrl+C). Next time, limit a command that doesn't end on its own: \`timeout 20 <command>\` at a shell prompt`
        // `output` is the command still running there.
        case 'busy':
            return `not sent: that terminal is still running an earlier command (${clip(output, 100)}); ask the user to stop it (Ctrl+C) or wait for it to end`
        // Not even the echo came back: the session isn't answering.
        case 'no-response':
            return 'no response: nothing came back from that terminal within 8 s, not even the echo of the command, so its connection has probably dropped (the command is not running); ask the user to press Enter in that tab or reconnect it'
        case 'failed':
            return 'could not send the command'
        case 'stopped':
            return 'stopped waiting; the command may still be running there'
        case 'disconnected':
            return 'disconnected'
        // Restored at start-up and never shown: its output can't come back yet.
        case 'not-shown':
            return 'not sent: that terminal hasn\'t been opened since the app started and didn\'t start when AI Chat showed it, so its output can\'t reach AI Chat; ask the user to click its tab once, then run again'
        default:
            return size
    }
}

/** Header for the collapsible step list. */
/** Most tool uses listed per reply in toolUseLines; the rest are counted. */
export const TOOL_USE_MAX_LINES = 15

// Steps without a command that still did something: an MCP tool, keeping or
// rolling back a configuration change, opening or closing a connection.
// Left out of the list, a later turn didn't know it had kept a change.
const ACTION_STEP = /^(MCP |Keep configuration change|Roll back configuration change|Connect to |Disconnect )/

/**
 * What a finished reply did with its tools, one line each: the commands it
 * ran (where, and how much came back), the MCP tools it called, and the
 * changes it kept or rolled back. Steps that only list, select or read
 * terminals are left out.
 */
export function toolUseLines (trail: AgentTrail | undefined): string[] {
    const used = (trail?.steps ?? []).filter(step => Boolean(step.code) || ACTION_STEP.test(step.text))
    const lines = used.slice(0, TOOL_USE_MAX_LINES).map(step => {
        const what = step.code ? `${step.text.replace(/:$/, '')} \`${step.code}\`` : step.text
        const outcome = step.status === 'failed' ? `failed${step.detail ? `: ${step.detail}` : ''}` : step.detail ?? ''
        return outcome ? `${what} → ${outcome}` : what
    })
    if (used.length > TOOL_USE_MAX_LINES) {
        lines.push(`…and ${used.length - TOOL_USE_MAX_LINES} more`)
    }
    return lines
}

/**
 * Added to an earlier reply when the conversation is sent again. Only the
 * reply's text is replayed, not its tool calls; seeing "I checked the
 * switches" with no command behind it, a model concluded it had made the
 * results up and retracted findings that were real.
 */
export function toolUseHistoryNote (trail: AgentTrail | undefined): string {
    const lines = toolUseLines(trail)
    if (!lines.length) {
        return ''
    }
    return [
        '[Note from the app, not part of the reply: tools this reply used. Their output is not repeated here.',
        ...lines.map(line => `- ${line}`),
        ']',
    ].join('\n')
}

/**
 * A reply without a copy of the app's own history note. Small models copy
 * the "[Note from the app …]" that ends an earlier reply into their answer
 * (llama3.1 8B did, reworded as "[Note from the app: tools this reply
 * used …]"); the user should never see it.
 */
export function withoutEchoedAppNote (text: string): string {
    const lines = text.split('\n')
    const kept: string[] = []
    for (let i = 0; i < lines.length; i++) {
        if (!/^\s*\[Note from the app\b/i.test(lines[i])) {
            kept.push(lines[i])
            continue
        }
        // Up to the line that closes it ("]" alone, or a line ending in "]").
        let end = i
        while (end < lines.length && !/\]\s*$/.test(lines[end])) {
            end++
        }
        i = end
    }
    return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Next to the outputs of one command run on several devices. llama3.1 8B
 * merged three LLDP tables into one view, dropped links, and gave a leaf's
 * links with the spine's port names.
 */
export function multiDeviceAnswerHint (devices: number): string {
    return `These outputs are from ${devices} different devices, each from its own side: in an interface or neighbor table the first column is that device's own port. Answer device by device, under each device's name, and give the rows that answer the question (each link or interface, not a count). Don't merge devices or move a row to another device.`
}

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
