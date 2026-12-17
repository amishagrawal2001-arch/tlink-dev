// Configuration changes on Arista EOS and Cisco IOS / IOS XE, made by the AI
// Chat agent with the user's approval: the pure part (junosConfig.ts has
// Junos's). chatTab.component.ts types the steps at the device's privileged
// prompt (`switch#`), one command at a time, and shows the approval card.
//
// EOS runs every change in one configuration session:
//   preview  configure session, the lines, end, configure session again,
//            show session-config diffs; the session stays open while the user
//            reviews the diff (abort when they cancel)
//   commit   show session-config diffs again and, when it is still the
//            approved one, commit timer hh:mm:ss: EOS undoes it by itself when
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
//
// NX-OS (10.1 and later: two-stage commit) and IOS XR stage the lines in
// configuration mode and commit them on trial, like Junos:
//   preview  NX-OS: show running-config (kept for the diff), configure
//            dual-stage and the lines (no diff before the commit: the card
//            shows the lines). IOS XR: configure exclusive, the lines, show
//            commit changes diff. Configuration mode stays open while the user
//            reviews (abort when they cancel).
//   commit   commit confirmed <seconds>: the device undoes it by itself when the
//            time is up unless it's confirmed (IOS XR takes 30 to 300 seconds).
//            The terminal stays in configuration mode: NX-OS rolls a trial back
//            at once when the session leaves it, and IOS XR confirms from there.
//            Checks run at that prompt (IOS XR needs do in front of show).
//   confirm  commit (Confirming commit for trial session.), then end; NX-OS
//            then copy running-config startup-config (IOS XR keeps commits)
//   rollback NX-OS: end, which rolls the trial back at once. IOS XR documents
//            no way to end a trial early: it rolls back by itself when the time
//            is up.

import { clampConfirmMinutes, CONFIG_MAX_LINES, configLineItems, ConfigLinesCheck } from './junosConfig'
import type { DeviceOs } from './deviceDetect'

/** How a device's configuration is changed: Junos commit confirmed, an EOS session, IOS's revert timer, or an NX-OS / IOS XR trial commit. */
export type ConfigPlatform = 'junos' | 'eos' | 'ios' | 'nxos' | 'iosxr'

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
        case 'nx-os':
            return 'nxos'
        case 'ios-xr':
            return 'iosxr'
        default:
            return undefined
    }
}

/** How the card and the agent name the platform. */
export const CONFIG_PLATFORM_LABELS: Record<ConfigPlatform, string> = { junos: 'Junos', eos: 'EOS', ios: 'IOS', nxos: 'NX-OS', iosxr: 'IOS XR' }

/** NX-OS and IOS XR: commit confirmed from configuration mode, which stays open until it's confirmed. */
export function trialCommitPlatform (platform: ConfigPlatform): boolean {
    return platform === 'nxos' || platform === 'iosxr'
}

/** IOS XR takes commit confirmed for 30 to 300 seconds. */
export const IOSXR_MAX_CONFIRM_MINUTES = 5

/** The minutes a change gets on this platform before the device undoes it. */
export function platformConfirmMinutes (platform: ConfigPlatform, minutes: unknown): number {
    const clamped = clampConfirmMinutes(minutes)
    return platform === 'iosxr' ? Math.min(clamped, IOSXR_MAX_CONFIRM_MINUTES) : clamped
}

/** The EOS commit timer, hh:mm:ss. */
export function eosTimer (minutes: number): string {
    const total = clampConfirmMinutes(minutes)
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}:00`
}

/** commit confirmed, in seconds (NX-OS takes 30 to 65535, IOS XR 30 to 300). */
export function trialCommitCommand (minutes: number): string {
    return `commit confirmed ${Math.max(30, Math.round(minutes * 60))}`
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
        case 'nxos':
        case 'iosxr':
            return trialCommitCommand(minutes)
    }
}

const CLI_MAX_LINE_CHARS = 500
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0a-\x1f\x7f]/
// Models copy whole snippets: these open and close configuration mode, and
// the app types its own.
const LEAD_IN = /^(enable|configure( terminal| dual-stage| exclusive)?|conf( t| term| terminal)?|config( t| terminal)?|configure session(\s+\S+)?)$/i
const LEAD_OUT = /^(end|exit|commit( confirmed( \d+)?)?|write( memory| mem)?|wr( mem)?|copy (running-config|run) (startup-config|start))$/i
// Not configuration lines: exec commands, and the ones that open, close or
// commit the session the app is driving.
const NOT_CONFIG = /^(end(?!-)|configure|conf|config|commit|abort|write|wr|copy|do|reload|enable|disable|terminal|show|rollback|boot|erase|delete|format|squeeze|clear|bash|run|telnet|ssh|ping|traceroute)\b/i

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
            return { ok: false, error: `Line has a "?": ${shown}. Cisco and EOS devices show help when ? is typed; leave it out.` }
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
const SECTION = /^(interface|vlan|router|line|ip(v6)? access-list|ipv[46] access-list|route-map|route-policy|class-map|policy-map|management|key chain|vrf (definition|instance)|vrf\s+\S+$|ip vrf|spanning-tree mst configuration|monitor session)\b/i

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

/** IOS XR puts the node in front of the hostname: `RP/0/RP0/CPU0:router#`. */
const XR_NODE = '(?:(?:RP|RSP|LC)/\\d+/\\w+/CPU\\d+:)?'
const CONFIG_PROMPT = new RegExp(`^${XR_NODE}[a-z][\\w.-]*\\([\\w./:-]+\\)#$`, 'i')
const EXEC_PROMPT = new RegExp(`^${XR_NODE}[a-z][\\w.-]*#$`, 'i')
const USER_PROMPT = new RegExp(`^${XR_NODE}[a-z][\\w.-]*>$`, 'i')

/** Where the terminal is on IOS, EOS, NX-OS or IOS XR: privileged EXEC (`sw1#`), user EXEC (`sw1>`), configuration mode, or elsewhere. */
export function cliPromptKind (promptLine: string): 'exec' | 'user' | 'config' | 'unknown' {
    const line = promptLine.trim()
    if (CONFIG_PROMPT.test(line)) {
        return 'config'
    }
    if (EXEC_PROMPT.test(line)) {
        return 'exec'
    }
    if (USER_PROMPT.test(line)) {
        return 'user'
    }
    return 'unknown'
}

/** NX-OS's two-stage configuration mode: `sw1(config-dual-stage)#`, `sw1(config-dual-stage-if)#`. */
export function nxosDualStagePrompt (promptLine: string): boolean {
    return /\(config-dual-stage[\w-]*\)#$/i.test(promptLine.trim())
}

/** What commit prints when it confirms a trial commit (IOS XR puts % in front). */
const TRIAL_CONFIRMED = /^%?\s*confirming commit for trial session/i

/**
 * Error lines from IOS or EOS (`% Invalid input`, `%No Rollback Confirmed
 * Change pending`), leaving out syslog messages (`%SYS-5-CONFIG_I: …`).
 */
export function cliErrors (output: string): string[] {
    return output.split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line.startsWith('%') && !/^%[A-Z0-9_]+-\d+-[A-Z0-9_]+:/.test(line) && !TRIAL_CONFIRMED.test(line))
}

/** EOS's warnings for a line it accepted (`! Interface does not exist. …`). */
export function cliWarnings (output: string): string[] {
    return output.split(/\r?\n/).map(line => line.trim()).filter(line => /^! \S/.test(line))
}

// ---- EOS ----

/** The change's session name. */
export function eosSessionName (id: string): string {
    return `tlink-ai-${id.replace(/[^a-z0-9]/gi, '').slice(0, 12) || 'change'}`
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

/** The `[OK]` / `Copy completed successfully.` of write memory, NX-OS's `Copy complete.` of copy running-config startup-config. */
export function savedToStartup (output: string): boolean {
    return /\[OK\]|copy completed? successfully|copy complete\b/i.test(output) && !cliErrors(output).length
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

// ---- NX-OS and IOS XR ----

export const NXOS_CONFIGURE_COMMAND = 'configure dual-stage'
export const NXOS_SAVE_COMMAND = 'copy running-config startup-config'
export const IOSXR_CONFIGURE_COMMAND = 'configure exclusive'
export const IOSXR_DIFF_COMMAND = 'show commit changes diff'

export function trialConfirmed (output: string): boolean {
    return output.split(/\r?\n/).some(line => TRIAL_CONFIRMED.test(line.trim()))
}

/**
 * IOS XR's `show commit changes diff` as diff lines: `+` added, `-` removed
 * (`+>` / `<-` for a changed line, `#` for a changed section), two spaces of
 * context; without its timestamp, header, `!` lines and `end`. '' when it
 * shows no change.
 */
export function iosxrDiff (output: string): string {
    const lines: string[] = []
    for (const raw of output.split(/\r?\n/)) {
        const line = raw.replace(/\s+$/, '')
        const mark = /^(\+>|<-|[+#-])\s?(.*)$/.exec(line)
        if (mark) {
            if (mark[2].trim() && !mark[2].trim().startsWith('!')) {
                lines.push(`${mark[1] === '<-' || mark[1] === '-' ? '-' : '+'}${mark[2]}`)
            }
        } else if (/^\s+\S/.test(line) && !/^\s*!/.test(line) && lines.length) {
            lines.push(` ${line.replace(/^\s{1,2}/, '')}`)
        }
    }
    while (lines.length && lines[lines.length - 1].startsWith(' ')) {
        lines.pop()
    }
    return lines.some(line => !line.startsWith(' ')) ? lines.join('\n') : ''
}

/**
 * Why a trial commit failed (a `%` error, `ERROR: …`, `Failed to commit …`),
 * with the lines that say what failed (NX-OS: `Verification failed for: …`);
 * '' when it didn't.
 */
export function trialCommitProblem (output: string): string {
    const errors = cliErrors(output)
    if (errors.length) {
        return errors.slice(0, 2).join(' ')
    }
    const lines = output.split(/\r?\n/).map(text => text.trim())
    if (!lines.some(text => /^(error\b|failed\b)|\bfailed to commit\b|\bcommit failed\b/i.test(text))) {
        return ''
    }
    return lines.filter(text => /\b(error|fail(ed|ure)?)\b/i.test(text)).slice(0, 3).join(' ')
}

/** IOS XR: a show command typed in configuration mode needs do in front. */
export function inConfigModeCommand (platform: ConfigPlatform, command: string): string {
    return platform === 'iosxr' && !/^do\s/i.test(command.trim()) ? `do ${command.trim()}` : command
}
