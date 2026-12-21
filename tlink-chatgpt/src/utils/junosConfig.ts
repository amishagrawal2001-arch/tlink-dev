// Configuration changes on Junos devices, made by the AI Chat agent with the
// user's approval. This file is the pure part: checking the lines the model
// sends, building what is typed into the terminal, and reading Junos's
// answers. chatTab.component.ts runs the steps and shows the approval card.
//
// Every change runs in an exclusive session (`configure exclusive`): Junos
// refuses `commit confirmed` in a private one ("commit confirmed not supported
// for private configuration"), and the lock keeps anyone else from committing
// while the user reviews the diff. The lines are loaded once:
//   open     load the lines, `show | compare`, `commit check`; the session
//            stays open, nothing committed, while the user reviews the diff
//   commit   (approved) `commit confirmed N`, then leave configuration mode:
//            Junos undoes it by itself after N minutes unless it's confirmed,
//            so a change that cuts the session off comes back on its own
//   discard  (cancelled, no change, or the check failed) `rollback 0`, leave
//   confirm  `commit`, which keeps it
//   rollback `rollback 1` + `commit`, before the N minutes are up
//
// open, commit and discard are typed at the Junos CLI one command at a time.
// At a shell prompt (root on Junos OS or Evolved) the lines go in a temp file
// for `load set`, and the app starts `cli` for them, because a `cli -c '…'`
// session ends with its command; confirm and rollback there are one `cli -c`.

/** The agent's tools for configuration changes. */
export const CONFIG_TOOL_NAMES = ['propose_config_change', 'confirm_config_change', 'rollback_config_change'] as const

export const CONFIG_MAX_LINES = 200
const CONFIG_MAX_LINE_CHARS = 1000
// 10, not 5: on a real 3-switch underlay a local model (llama3.1:8b on a laptop
// CPU) kept the first change about 4 minutes after committing it.
export const COMMIT_CONFIRM_DEFAULT_MINUTES = 10
export const COMMIT_CONFIRM_MAX_MINUTES = 60
/** At most this many characters per typed shell line when staging the file. */
const STAGE_CHUNK_CHARS = 2500

const STATEMENT = /^(set|delete|deactivate|activate|insert|rename|annotate|protect|unprotect)\s+\S/
// Whole top-level sections: a typo away from removing every interface.
const TOP_LEVEL_ONLY = /^(delete|deactivate)\s+\S+\s*$/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0a-\x1f\x7f]/

export type ConfigLinesCheck = { ok: true, lines: string[] } | { ok: false, error: string }

/**
 * A list written as text: `["a", "b"]`, or Python's `['a', 'b']`. Small
 * local models send array arguments that way.
 */
function listWrittenAsText (text: string): string[] | null {
    const trimmed = text.trim()
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
        return null
    }
    const attempts = [trimmed]
    // Python's quoting: 'a' → "a" (only when there are no double quotes to confuse).
    if (!trimmed.includes('"')) {
        attempts.push(trimmed.replace(/'((?:[^'\\]|\\.)*)'/g, (_m, inner: string) => JSON.stringify(inner.replace(/\\'/g, '\''))))
    }
    for (const attempt of attempts) {
        try {
            const parsed = JSON.parse(attempt)
            if (Array.isArray(parsed) && parsed.every(item => typeof item === 'string')) {
                return parsed
            }
        } catch {
            // Not a list; the caller uses the text as it is.
        }
    }
    return null
}

/**
 * The raw lines of the model's `lines` argument: an array, one string with a
 * line per row, or either holding a list written as text.
 */
export function configLineItems (raw: unknown): string[] {
    const items = Array.isArray(raw)
        ? raw.filter((item): item is string => typeof item === 'string')
        : typeof raw === 'string' ? [raw] : []
    return items.flatMap(item => listWrittenAsText(item) ?? [item]).flatMap(item => item.split(/\r?\n/))
}

/**
 * The model's `lines` argument as configuration statements, or why not.
 * Takes an array or one string with a statement per line; blank lines and
 * `#` comments are dropped.
 */
export function checkConfigLines (raw: unknown): ConfigLinesCheck {
    const all = configLineItems(raw).map(line => line.replace(/\t/g, ' ').trim()).filter(line => line && !line.startsWith('#'))
    // Once each: llama3.1:8b sent the same delete twice, and the card listed both.
    const lines = [...new Set(all)]
    if (!lines.length) {
        return { ok: false, error: 'lines is required: the set/delete statements to apply, one per item.' }
    }
    if (lines.length > CONFIG_MAX_LINES) {
        return { ok: false, error: `Too many lines (${lines.length}); send at most ${CONFIG_MAX_LINES} per change.` }
    }
    for (const line of lines) {
        const shown = line.length > 80 ? `${line.slice(0, 77)}...` : line
        if (line.length > CONFIG_MAX_LINE_CHARS) {
            return { ok: false, error: `Line too long: ${shown}` }
        }
        if (CONTROL.test(line)) {
            return { ok: false, error: `Line has a control character: ${shown}` }
        }
        if (!STATEMENT.test(line)) {
            return { ok: false, error: `Not a configuration statement: ${shown}. Send set, delete, deactivate, activate, insert, rename or annotate lines only, without configure, commit or run.` }
        }
        if (TOP_LEVEL_ONLY.test(line)) {
            return { ok: false, error: `Too broad: ${shown} would remove a whole section. Name the exact statement to delete.` }
        }
        // csh (root's shell on Junos OS) expands ! even inside single quotes.
        if (line.includes('!')) {
            return { ok: false, error: `Line has a "!": ${shown}. Leave it out.` }
        }
        // `set … plain-text-password` asks for the password interactively.
        if (/\bplain-text-password\b/.test(line)) {
            return { ok: false, error: 'Passwords can\'t be set this way: the user sets them on the device.' }
        }
    }
    return { ok: true, lines }
}

/** The commit comment: the model's summary, reduced to plain characters. */
export function commitComment (summary: string, suffix = ''): string {
    const clean = String(summary || '').replace(/[^\w .,:/@+()=-]/g, ' ').replace(/\s+/g, ' ').trim()
    const prefix = 'nexterm-ai: '
    const tail = suffix ? ` (${suffix})` : ''
    // 70 characters in all.
    const room = 70 - prefix.length - tail.length
    const body = clean.length > room ? `${clean.slice(0, room - 3).trim()}...` : clean
    return `${prefix}${body || 'change'}${tail}`
}

export function clampConfirmMinutes (value: unknown): number {
    const minutes = Math.floor(Number(value))
    return Number.isFinite(minutes) && minutes >= 1 ? Math.min(COMMIT_CONFIRM_MAX_MINUTES, minutes) : COMMIT_CONFIRM_DEFAULT_MINUTES
}

/** Where the lines are staged on the device for `load set`, at a shell prompt. */
export function stagePath (id: string): string {
    return `/var/tmp/nexterm-ai-${id.replace(/[^a-z0-9]/gi, '').slice(0, 16) || 'change'}.set`
}

function shellQuote (text: string): string {
    return `'${text.replace(/'/g, '\'\\\'\'')}'`
}

/**
 * Shell commands that write `lines` to `path`, one statement per line. Long
 * changes go in several appends so no typed line gets very long.
 */
export function stageCommands (path: string, lines: string[]): string[] {
    const commands: string[] = []
    let chunk: string[] = []
    let size = 0
    const flush = (): void => {
        if (chunk.length) {
            commands.push(`printf '%s\\n' ${chunk.join(' ')} ${commands.length ? '>>' : '>'} ${path}`)
            chunk = []
            size = 0
        }
    }
    for (const line of lines) {
        const quoted = shellQuote(line)
        if (size && size + quoted.length > STAGE_CHUNK_CHARS) {
            flush()
        }
        chunk.push(quoted)
        size += quoted.length + 1
    }
    flush()
    return commands
}

/** The diff command, as the steps send it. */
export const CONFIG_COMPARE_COMMAND = 'show | compare | no-more'

export type ConfigStep = 'open' | 'commit' | 'discard' | 'confirm' | 'rollback'

/** The Junos CLI commands of one step, in order. open leaves the session open; commit and discard close it. */
export function configStepCommands (step: ConfigStep, options: { lines?: string[], path?: string, minutes?: number, comment?: string }): string[] {
    const load = options.path ? [`load set ${options.path}`] : options.lines ?? []
    const comment = `comment "${options.comment ?? 'nexterm-ai'}"`
    switch (step) {
        case 'open':
            return ['configure exclusive', ...load, CONFIG_COMPARE_COMMAND, 'commit check']
        case 'commit':
            return [`commit confirmed ${clampConfirmMinutes(options.minutes)} ${comment}`, 'exit']
        case 'discard':
            return ['rollback 0', 'exit']
        case 'confirm':
            return ['configure exclusive', `commit ${comment}`, 'exit']
        case 'rollback':
            return ['configure exclusive', 'rollback 1', CONFIG_COMPARE_COMMAND, `commit ${comment}`, 'exit']
    }
}

/** One step as a single shell command: `cli -c '…'` (comments have no single quotes). */
export function cliCommand (commands: string[]): string {
    return `cli -c ${shellQuote(commands.join('; '))}`
}

/** Text after a configuration-mode prompt that Junos prints between commands. */
const NOISE = /^(\[edit\]|warning: uncommitted changes will be discarded on exit|Entering configuration mode|Exiting configuration mode|The configuration has been changed but not committed|load complete|\{master:\d+\}(\[edit\])?|\{(backup|linecard):\d+\})$/

/** Junos refused to open the session (someone else's uncommitted edits, a lock). */
export function sessionError (output: string): string | undefined {
    const lines = output.split(/\r?\n/).map(line => line.trim())
    const index = lines.findIndex(line => /^error: (shared configuration database modified|configuration database (locked|modified)|.*exclusive)/i.test(line))
    if (index < 0) {
        return undefined
    }
    const users = lines.slice(index + 1).filter(line => /^\S+ terminal \S+/i.test(line) || /^Users currently editing/i.test(line)).slice(0, 4)
    return [lines[index], ...users].join(' ')
}

/** What `load set` printed: the output up to its `load complete` line (all of it when there is none). */
export function loadSection (output: string): string {
    const match = /^load complete.*$/m.exec(output)
    return match ? output.slice(0, match.index + match[0].length) : output
}

/** The errors from loading the lines (`load set` or typed statements), if any. */
export function loadErrors (output: string): string[] {
    const lines = output.split(/\r?\n/).map(line => line.replace(/\s+$/, ''))
    const errors: string[] = []
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim()
        if (/^load complete \(\d+ errors?\)$/.test(line)) {
            continue
        }
        if (/syntax error|^error:|unknown command|invalid (value|interface|ip address|prefix)|is not a valid|missing argument/i.test(line)) {
            // Junos puts the offending statement on the lines just above.
            const context = lines.slice(Math.max(0, i - 2), i).map(text => text.trim()).filter(text => text && !NOISE.test(text) && !/^\^$/.test(text))
            errors.push([...context, line].join(' '))
        }
    }
    return [...new Set(errors)]
}

const DIFF_LINE = /^(\[edit.*\]|[-+!] .*|[-+!]$|\s+\S.*)$/

/** The `show | compare` block: from its first `[edit …]` header to the first line that isn't part of a diff. */
export function extractCompare (output: string): string {
    const lines = output.split(/\r?\n/).map(line => line.replace(/\s+$/, ''))
    let start = -1
    for (let i = 0; i < lines.length && start < 0; i++) {
        // A header followed by changed lines; a bare `[edit]` right before
        // another header is the session's context line.
        if (/^\[edit.*\]$/.test(lines[i]) && !/^\[edit.*\]$/.test(lines[i + 1] ?? '') && lines.slice(i + 1, i + 60).some(next => /^[-+!] /.test(next))) {
            start = i
        }
    }
    if (start < 0) {
        return ''
    }
    const block: string[] = []
    for (const line of lines.slice(start)) {
        if (!line) {
            continue
        }
        if (!DIFF_LINE.test(line) || /^\s*(configuration check succeeds|commit complete|error:)/.test(line)) {
            break
        }
        block.push(line)
    }
    // A trailing bare `[edit]` is the prompt's context line, not the diff's.
    while (block.length && /^\[edit\]$/.test(block[block.length - 1])) {
        block.pop()
    }
    return block.join('\n')
}

/** Junos's error block from a failed commit: from the first non-diff line before `error:` to the error. */
function commitMessages (output: string): string {
    const lines = output.split(/\r?\n/).map(line => line.replace(/\s+$/, '')).filter(line => line.trim() && !NOISE.test(line.trim()))
    const errorAt = lines.findIndex(line => line.trim().startsWith('error:'))
    if (errorAt < 0) {
        return lines.slice(-6).join('\n')
    }
    let from = errorAt
    while (from > 0 && errorAt - from < 12 && !/^[-+!] /.test(lines[from - 1])) {
        from--
    }
    return lines.slice(from, errorAt + 1).join('\n')
}

/** Whether `commit check` passed, and Junos's messages when it didn't. */
export function commitCheckResult (output: string): { ok: boolean, messages: string } {
    if (output.includes('configuration check succeeds') && !/error: (configuration check-out failed|commit failed)/.test(output)) {
        return { ok: true, messages: '' }
    }
    return { ok: false, messages: commitMessages(output) }
}

/** A `commit confirmed` that went through: the minutes Junos will wait, or why it failed. */
export function commitConfirmedResult (output: string): { ok: true, minutes: number } | { ok: false, messages: string } {
    const confirmed = /rolled back in (\d+) minutes?/.exec(output)
    if (output.includes('commit complete') && confirmed && !/^error:/m.test(output)) {
        return { ok: true, minutes: Number(confirmed[1]) }
    }
    return { ok: false, messages: commitMessages(output) }
}

/** A plain `commit` (confirm or rollback) that went through, or why it failed. */
export function commitResult (output: string): { ok: true } | { ok: false, messages: string } {
    if (output.includes('commit complete') && !/^error:/m.test(output)) {
        return { ok: true }
    }
    return { ok: false, messages: commitMessages(output) }
}

/** Where the terminal is: a shell, the Junos CLI, or already in configuration mode. */
export function junosPromptKind (promptLine: string, isShell: boolean): 'shell' | 'cli' | 'config' | 'unknown' {
    const line = promptLine.trim()
    if (isShell) {
        return 'shell'
    }
    if (/^(\{[^}]*\}\s*)?[\w.-]+@[\w.-]+#$/.test(line)) {
        return 'config'
    }
    if (/^(\{[^}]*\}\s*)?[\w.-]+@[\w.-]+>$/.test(line)) {
        return 'cli'
    }
    return 'unknown'
}

/** Counts of added and removed lines in a `show | compare` block. */
export function diffStats (diff: string): { added: number, removed: number } {
    const lines = diff.split('\n')
    return {
        added: lines.filter(line => line.startsWith('+')).length,
        removed: lines.filter(line => line.startsWith('-')).length,
    }
}
