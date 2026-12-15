// Configuration changes on Arista EOS and Cisco IOS / IOS XE, made by the AI
// Chat agent with the user's approval: the pure part (junosConfig.ts has
// Junos's). chatTab.component.ts types the steps at the device's privileged
// prompt (`switch#`), one command at a time, and shows the approval card.
//
// EOS runs every change in a configuration session:
//   preview  configure session, the lines, end, configure session again,
//            show session-config diffs, abort
//   commit   the same in a new session, then (when the diff is still the
//            approved one) commit timer hh:mm:ss: EOS undoes it by itself when
//            the time is up unless it's confirmed
//   confirm  configure session <name> commit, then write memory
//   rollback configure session <name> abort
//
// IOS / IOS XE has no candidate configuration, so there is no diff before the
// change: the card shows the lines, and the diff once they're applied.
//   preview  show archive (the revert timer needs the configuration archive)
//            and show running-config, kept for the diff
//   commit   configure terminal revert timer N, the lines, end: IOS reverts by
//            itself after N minutes unless confirmed; a rejected line reverts
//            it at once (configure revert now)
//   confirm  configure confirm, then write memory
//   rollback configure revert now

import { clampConfirmMinutes, CONFIG_MAX_LINES, configLineItems, ConfigLinesCheck } from './junosConfig'
import type { DeviceOs } from './deviceDetect'

/** How a device's configuration is changed: Junos commit confirmed, an EOS session, or IOS's revert timer. */
export type ConfigPlatform = 'junos' | 'eos' | 'ios'

/** The platform for a device type, or undefined when the agent can't change its configuration. */
export function configPlatformFor (variant: DeviceOs): ConfigPlatform | undefined {
    switch (variant) {
        case 'junos':
        case 'evo':
            return 'junos'
        case 'eos':
            return 'eos'
        case 'ios':
        case 'ios-xe':
            return 'ios'
        default:
            return undefined
    }
}

/** The EOS commit timer, hh:mm:ss. */
export function eosTimer (minutes: number): string {
    const total = clampConfirmMinutes(minutes)
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}:00`
}

/** What undoes a change by itself, as the card and the agent name it. */
export function selfUndoName (platform: ConfigPlatform, minutes: number): string {
    switch (platform) {
        case 'junos':
            return `commit confirmed ${minutes}`
        case 'eos':
            return `commit timer ${eosTimer(minutes)}`
        case 'ios':
            return `configure terminal revert timer ${minutes}`
    }
}

const CLI_MAX_LINE_CHARS = 500
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0a-\x1f\x7f]/
// Models copy whole snippets: these open and close configuration mode, and
// the app types its own.
const LEAD_IN = /^(enable|configure( terminal)?|conf( t| term| terminal)?|config( t| terminal)?|configure session(\s+\S+)?)$/i
const LEAD_OUT = /^(end|exit|commit|write( memory| mem)?|wr( mem)?|copy (running-config|run) (startup-config|start))$/i
// Not configuration lines: exec commands, and the ones that open, close or
// commit the session the app is driving.
const NOT_CONFIG = /^(end|configure|conf|config|commit|abort|write|wr|copy|do|reload|enable|disable|terminal|show|rollback|boot|erase|delete|format|squeeze|clear|bash|run|telnet|ssh|ping|traceroute)\b/i

/**
 * The model's `lines` for IOS or EOS: configuration-mode lines in the order
 * they're typed (`interface Ethernet1`, `description …`, `exit`), or why not.
 * Blank lines and `!` comments are dropped, and so are a leading
 * `configure terminal` and a trailing `end` / `write memory`.
 */
export function checkCliConfigLines (raw: unknown): ConfigLinesCheck {
    const lines = configLineItems(raw).map(line => line.replace(/\t/g, ' ').trim()).filter(line => line && !line.startsWith('!'))
    while (lines.length && LEAD_IN.test(lines[0])) {
        lines.shift()
    }
    while (lines.length && LEAD_OUT.test(lines[lines.length - 1])) {
        lines.pop()
    }
    if (!lines.length) {
        return { ok: false, error: 'lines is required: the configuration-mode lines to apply, in order (for example "interface Ethernet1", "description uplink", "exit").' }
    }
    if (lines.length > CONFIG_MAX_LINES) {
        return { ok: false, error: `Too many lines (${lines.length}); send at most ${CONFIG_MAX_LINES} per change.` }
    }
    for (const line of lines) {
        const shown = line.length > 80 ? `${line.slice(0, 77)}...` : line
        if (line.length > CLI_MAX_LINE_CHARS) {
            return { ok: false, error: `Line too long: ${shown}` }
        }
        if (CONTROL.test(line)) {
            return { ok: false, error: `Line has a control character: ${shown}` }
        }
        // Configuration lines start with a word or a number (an ACL sequence); never with [, { or quotes.
        if (!/^[a-z0-9]/i.test(line)) {
            return { ok: false, error: `Not a configuration line: ${shown}. Send each line as its own item of lines, as typed at the prompt (for example "interface Ethernet1", "description uplink", "exit").` }
        }
        // Typed at the device's prompt, `?` shows help instead.
        if (line.includes('?')) {
            return { ok: false, error: `Line has a "?": ${shown}. IOS and EOS show help when ? is typed; leave it out.` }
        }
        if (NOT_CONFIG.test(line)) {
            return { ok: false, error: `Not a configuration line: ${shown}. Send configuration-mode lines only (interface …, description …, exit): the app adds configure, end, commit and write memory, and show commands go through run_terminal_command.` }
        }
        // IOS rolls the change back from the archive.
        if (/^((no|default)\s+)?archive\b/i.test(line)) {
            return { ok: false, error: 'The configuration archive can\'t be changed this way: IOS uses it to roll the change back. Give the user those lines to apply themselves.' }
        }
        if (/^banner\b/i.test(line)) {
            return { ok: false, error: 'Banners can\'t be set this way (they span several lines): give the user the banner lines to apply themselves.' }
        }
        // Asks questions at the prompt.
        if (/^crypto\s+key\b/i.test(line)) {
            return { ok: false, error: 'crypto key commands ask questions at the prompt, so they can\'t be sent this way: give the user the lines.' }
        }
        if (/\b(password|secret|key-string)\b/i.test(line)) {
            return { ok: false, error: 'Passwords and secrets can\'t be set this way: the user sets them on the device.' }
        }
    }
    if (lines.every(line => /^exit$/i.test(line))) {
        return { ok: false, error: 'lines has nothing to apply, only exit.' }
    }
    return { ok: true, lines }
}

// Lines that open a section; the lines after them belong to it until exit.
const SECTION = /^(interface|vlan|router|line|ip(v6)? access-list|route-map|class-map|policy-map|management|key chain|vrf (definition|instance)|ip vrf|spanning-tree mst configuration|monitor session)\b/i

/** The lines as the card shows them: indented under the section they're typed in. */
export function indentCliLines (lines: string[]): string[] {
    let depth = 0
    const pad = (): string => '  '.repeat(depth)
    return lines.map(line => {
        const negated = /^(no|default)\s+/i.test(line)
        if (SECTION.test(line.replace(/^(no|default)\s+/i, ''))) {
            depth = negated ? 0 : 1
            return line
        }
        if (/^address-family\b/i.test(line) && depth) {
            const shown = pad() + line
            depth = 2
            return shown
        }
        if (/^(exit|exit-address-family)$/i.test(line)) {
            depth = Math.max(0, depth - 1)
            return pad() + line
        }
        return pad() + line
    })
}

/** Where the terminal is on IOS or EOS: privileged EXEC (`sw1#`), user EXEC (`sw1>`), configuration mode, or elsewhere. */
export function cliPromptKind (promptLine: string): 'exec' | 'user' | 'config' | 'unknown' {
    const line = promptLine.trim()
    if (/^[a-z][\w.-]*\([\w./:-]+\)#$/i.test(line)) {
        return 'config'
    }
    if (/^[a-z][\w.-]*#$/i.test(line)) {
        return 'exec'
    }
    if (/^[a-z][\w.-]*>$/i.test(line)) {
        return 'user'
    }
    return 'unknown'
}

/**
 * Error lines from IOS or EOS (`% Invalid input`, `%No Rollback Confirmed
 * Change pending`), leaving out syslog messages (`%SYS-5-CONFIG_I: …`).
 */
export function cliErrors (output: string): string[] {
    return output.split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.startsWith('%') && !/^%[A-Z0-9_]+-\d+-[A-Z0-9_]+:/.test(line))
}

/** EOS's warnings for a line it accepted (`! Interface does not exist. …`). */
export function cliWarnings (output: string): string[] {
    return output.split(/\r?\n/).map(line => line.trim()).filter(line => /^! \S/.test(line))
}

// ---- EOS ----

/** The session's name; preview and commit use different ones (a session can't be reused). */
export function eosSessionName (id: string, step: 'preview' | 'commit'): string {
    const clean = id.replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'change'
    return step === 'preview' ? `tlink-ai-chk-${clean}` : `tlink-ai-${clean}`
}

export const EOS_DIFF_COMMAND = 'show session-config diffs'

/**
 * Enter a session, type the lines, and come back to the session's top level
 * (end, then configure session again, whatever sub-mode the lines ended in),
 * then the diff. Next comes `abort` or `commit timer`.
 */
export function eosStageCommands (session: string, lines: string[]): string[] {
    return [`configure session ${session}`, ...lines, 'end', `configure session ${session}`, EOS_DIFF_COMMAND]
}

/** The diff of `show session-config diffs`, without its `---` / `+++` file lines. */
export function extractUnifiedDiff (output: string): string {
    const lines = output.split(/\r?\n/).map(line => line.replace(/\s+$/, ''))
    const start = lines.findIndex(line => line.startsWith('@@'))
    if (start < 0) {
        return ''
    }
    const block: string[] = []
    for (const line of lines.slice(start)) {
        if (!line) {
            continue
        }
        if (!/^(@@|[-+ ])/.test(line) || /^(---|\+\+\+) /.test(line)) {
            break
        }
        block.push(line)
    }
    return block.join('\n')
}

// ---- IOS / IOS XE ----

export const IOS_ARCHIVE_COMMAND = 'show archive'

/** The archive has a path, so `configure terminal revert timer` can save the configuration to roll back to. */
export function iosArchiveReady (output: string): boolean {
    return /next archive file will be named/i.test(output) && !/not (enabled|configured|specified)/i.test(output)
}

export const RUNNING_CONFIG_COMMAND = 'show running-config'
export const IOS_LAST_CHANGE_COMMAND = 'show running-config | include Last configuration change'

/** The `! Last configuration change at …` line, to notice someone else's change since the preview ('' when there's none). */
export function iosLastChange (output: string): string {
    const line = output.split(/\r?\n/).find(text => /^!\s*Last configuration change at /i.test(text.trim()))
    return line ? line.trim().replace(/\s+/g, ' ') : ''
}

export function iosRevertCommand (minutes: number): string {
    return `configure terminal revert timer ${clampConfirmMinutes(minutes)}`
}

export const IOS_TIMER_STATUS_COMMAND = 'show archive config rollback timer'

/** The revert timer is running (`show archive config rollback timer` doesn't say none is pending). */
export function iosTimerPending (output: string): boolean {
    return !/no rollback confirmed change pending/i.test(output) && !cliErrors(output).length
}

/** The `[OK]` / `Copy completed successfully.` of write memory. */
export function savedToStartup (output: string): boolean {
    return /\[OK\]|copy completed successfully/i.test(output) && !cliErrors(output).length
}

// ---- Running configuration diff (IOS) ----

/** Lines that change without a configuration change. */
const VOLATILE = /^(Building configuration|Current configuration\s*:|ntp clock-period\b|end$)/i

/**
 * `show running-config` as configuration lines: no header, `!` comments,
 * blank lines, volatile lines or prompt; indentation kept.
 */
export function runningConfigLines (output: string): string[] {
    return output.split(/\r?\n/)
        .map(line => line.replace(/\s+$/, ''))
        .filter(line => line.trim() && !line.trim().startsWith('!') && !VOLATILE.test(line.trim()) && !/^[\w.-]+(\([^)]*\))?[#>]$/.test(line.trim()))
}

interface LineChange { kind: ' ' | '+' | '-', text: string }

/** A line diff: common start and end skipped, a longest common subsequence in between. */
function lineDiff (a: string[], b: string[]): LineChange[] {
    let start = 0
    while (start < a.length && start < b.length && a[start] === b[start]) {
        start++
    }
    let endA = a.length
    let endB = b.length
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA--
        endB--
    }
    const midA = a.slice(start, endA)
    const midB = b.slice(start, endB)
    const ops: LineChange[] = []
    if (midA.length * midB.length > 4_000_000) {
        ops.push(...midA.map(text => ({ kind: '-' as const, text })), ...midB.map(text => ({ kind: '+' as const, text })))
    } else {
        const table = Array.from({ length: midA.length + 1 }, () => new Uint32Array(midB.length + 1))
        for (let i = midA.length - 1; i >= 0; i--) {
            for (let j = midB.length - 1; j >= 0; j--) {
                table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
            }
        }
        let i = 0
        let j = 0
        while (i < midA.length && j < midB.length) {
            if (midA[i] === midB[j]) {
                ops.push({ kind: ' ', text: midA[i++] })
                j++
            } else if (table[i + 1][j] >= table[i][j + 1]) {
                ops.push({ kind: '-', text: midA[i++] })
            } else {
                ops.push({ kind: '+', text: midB[j++] })
            }
        }
        ops.push(...midA.slice(i).map(text => ({ kind: '-' as const, text })), ...midB.slice(j).map(text => ({ kind: '+' as const, text })))
    }
    return [
        ...a.slice(0, start).map(text => ({ kind: ' ' as const, text })),
        ...ops,
        ...a.slice(endA).map(text => ({ kind: ' ' as const, text })),
    ]
}

interface ConfigBlock { header: string, children: string[] }

/** Top-level lines, each with the indented lines under it. */
function configBlocks (lines: string[]): ConfigBlock[] {
    const blocks: ConfigBlock[] = []
    for (const line of lines) {
        if (/^\S/.test(line) || !blocks.length) {
            blocks.push({ header: line, children: [] })
        } else {
            blocks[blocks.length - 1].children.push(line)
        }
    }
    return blocks
}

const indentOf = (line: string): number => line.length - line.trimStart().length

/**
 * What changed between two running configurations, section by section:
 * an unchanged section header (`interface Ethernet1`) as context, then its
 * changed lines as `+ …` / `- …`, under the sub-section lines they belong to.
 */
export function configDiff (before: string[], after: string[]): string {
    const old = configBlocks(before)
    const now = configBlocks(after)
    // The same header twice (two `banner` lines…) is told apart by its count.
    const keys = (blocks: ConfigBlock[]): string[] => {
        const seen = new Map<string, number>()
        return blocks.map(block => {
            const count = (seen.get(block.header) ?? 0) + 1
            seen.set(block.header, count)
            return `${count}\u0000${block.header}`
        })
    }
    const oldKeys = keys(old)
    const nowKeys = keys(now)
    const nowIndex = new Map(nowKeys.map((key, index) => [key, index]))
    const oldIndex = new Map(oldKeys.map((key, index) => [key, index]))
    // A removed section is shown after the nearest earlier one that's still there.
    const removedAfter = new Map<number, ConfigBlock[]>()
    let anchor = -1
    old.forEach((block, index) => {
        const at = nowIndex.get(oldKeys[index])
        if (at !== undefined) {
            anchor = at
        } else {
            removedAfter.set(anchor, [...removedAfter.get(anchor) ?? [], block])
        }
    })
    const out: string[] = []
    const whole = (kind: '+' | '-', block: ConfigBlock): void => {
        out.push(`${kind} ${block.header}`, ...block.children.map(child => `${kind} ${child}`))
    }
    for (const block of removedAfter.get(-1) ?? []) {
        whole('-', block)
    }
    now.forEach((block, index) => {
        const was = oldIndex.get(nowKeys[index])
        if (was === undefined) {
            whole('+', block)
        } else {
            const changes = lineDiff(old[was].children, block.children)
            if (changes.some(change => change.kind !== ' ')) {
                out.push(block.header)
                const shown = new Set<number>()
                const top = Math.min(...changes.map(change => indentOf(change.text)))
                changes.forEach((change, at) => {
                    if (change.kind === ' ') {
                        return
                    }
                    // The unchanged lines it sits under (`address-family ipv4`…).
                    const parents: number[] = []
                    let depth = indentOf(change.text)
                    for (let p = at - 1; p >= 0 && depth > top; p--) {
                        if (changes[p].kind === ' ' && indentOf(changes[p].text) < depth) {
                            parents.unshift(p)
                            depth = indentOf(changes[p].text)
                        }
                    }
                    for (const p of parents.filter(item => !shown.has(item))) {
                        shown.add(p)
                        out.push(`  ${changes[p].text}`)
                    }
                    out.push(`${change.kind} ${change.text}`)
                })
            }
        }
        for (const removed of removedAfter.get(index) ?? []) {
            whole('-', removed)
        }
    })
    return out.join('\n')
}
