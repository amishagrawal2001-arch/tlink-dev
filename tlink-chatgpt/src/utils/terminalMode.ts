// A Linux/FreeBSD shell prompt: `root@host:~#`, `[vrf:none] root@host:~#`,
// `user@host:/var/log$`, `root@host:~ %`, `bash-5.1#`, and the Junos OS
// (FreeBSD) shell's `root@host:RE:0%` or `root@host%`. A Junos CLI prompt
// (`root@host>`, or `root@host#` in configuration mode) has no `:path` and
// never ends in `%`.
const SHELL_PROMPT = /(?:^|\s)[\w.-]+@[\w.-]+(?::[~/]\S*\s?[#$%]|(?::RE:\d+)?\s?%)$|^-?(?:ba|z|k|c|tc)?sh(?:-[\d.]+)?[#$]$/

// Operational verbs that exist only in the Junos CLI. `ping`/`traceroute`
// also exist in the shell (with different syntax), so they are left alone.
const JUNOS_CLI_ONLY = /^(show|monitor|request)\b/i

/** The last non-empty line of captured output — the prompt the terminal is sitting at. */
export function currentPromptLine (output: string): string {
    const lines = output.split(/\r\n|\r|\n/)
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim()
        if (line) {
            return line
        }
    }
    return ''
}

export function isShellPrompt (line: string): boolean {
    return SHELL_PROMPT.test(line.trim())
}

/**
 * Logging into a Junos/EVO box as root lands in its Linux shell, where a CLI
 * command fails with `-sh: show: command not found`. When the terminal is at
 * a shell prompt, send the command as `cli -c '…'`, which runs it in the
 * Junos CLI and returns to the shell (the session's mode doesn't change).
 */
export function adaptCommandForPrompt (command: string, promptLine: string, variant: string): { command: string, wrapped: boolean } {
    const unchanged = { command, wrapped: false }
    if (variant !== 'junos' && variant !== 'evo') {
        return unchanged
    }
    const trimmed = command.trim()
    if (!JUNOS_CLI_ONLY.test(trimmed) || /[\r\n]/.test(trimmed) || !isShellPrompt(promptLine)) {
        return unchanged
    }
    if (!trimmed.includes('\'')) {
        return { command: `cli -c '${trimmed}'`, wrapped: true }
    }
    if (!trimmed.includes('"')) {
        return { command: `cli -c "${trimmed}"`, wrapped: true }
    }
    return unchanged
}

// Read-only Unix filters that may follow a Junos command at the shell
// (`show lldp neighbors | grep ae1`): they run on cli's output, outside the
// quotes. Not sort (-o writes a file), awk or sed (they can run or write).
const SHELL_FILTER_NAME = /^(?:grep|egrep|fgrep|head|tail|wc|cut|tr|uniq)\b/

/** One filter after the Junos command that is safe to run in the shell. */
function isSafeShellFilter (segment: string): boolean {
    if (!SHELL_FILTER_NAME.test(segment)) {
        return false
    }
    // `tail -f` / `-F` / `--follow` would never end.
    if (/^tail\b.*\s(?:-[A-Za-z]*[fF]|--follow\b)/.test(segment)) {
        return false
    }
    // Quoted text is the filter's pattern: single quotes expand nothing,
    // double quotes are fine without $, ` or \. Outside quotes, no
    // redirection, substitution, chaining or escapes.
    const unquoted = segment.replace(/'[^']*'/g, '').replace(/"[^"$`\\]*"/g, '')
    return !/[;&<>$`()\\"']/.test(unquoted)
}

/** `command` split at each `|` outside quotes (a `||` is never a split). */
function pipeSegments (command: string): string[] | null {
    const segments: string[] = []
    let quote = ''
    let start = 0
    for (let i = 0; i < command.length; i++) {
        const char = command[i]
        if (quote) {
            if (char === quote) {
                quote = ''
            }
        } else if (char === '"' || char === '\'') {
            quote = char
        } else if (char === '|') {
            if (command[i + 1] === '|' || command[i - 1] === '|') {
                return null
            }
            segments.push(command.slice(start, i).trim())
            start = i + 1
        }
    }
    segments.push(command.slice(start).trim())
    return quote ? null : segments
}

/**
 * The Junos part of a command and the read-only shell filters after it:
 * `show lldp neighbors | match ae | grep et-0` → `show lldp neighbors | match ae`
 * and `| grep et-0`. Without such a tail (or with anything else in it), the
 * whole command is the Junos part.
 */
export function splitShellFilters (command: string): { junos: string, shell: string } {
    const segments = pipeSegments(command.trim())
    const whole = { junos: command, shell: '' }
    if (!segments) {
        return whole
    }
    const first = segments.findIndex((segment, index) => index > 0 && isSafeShellFilter(segment))
    if (first < 1 || !segments.slice(first).every(isSafeShellFilter)) {
        return whole
    }
    return { junos: segments.slice(0, first).join(' | '), shell: segments.slice(first).map(segment => `| ${segment}`).join(' ') }
}

/**
 * A Junos CLI command with its single-quoted text in double quotes. The CLI
 * doesn't take `'` as a quote (checked on a QFX5230, 25.2X100-EVO):
 * `match 'input errors'` is a syntax error, and `match 'error'` silently
 * matches nothing, which reads as "no errors". Only text without `"`, `$`,
 * backticks, `\` or `!` is requoted, so a shell (and the safety check)
 * reads the command the same either way; anything else is left as it is.
 */
export function junosQuotes (command: string): string {
    // `cli -c "show x | match 'y'"`, written by the model: requote inside,
    // then wrap in single quotes, which the shell passes on unchanged.
    const wrapped = /^(\s*cli\s+-c\s+)"([^"\\$`!]*)"(\s*(?:\|.*)?)$/i.exec(command)
    if (wrapped) {
        const inner = junosQuotes(wrapped[2])
        return inner !== wrapped[2] && !inner.includes('\'') ? `${wrapped[1]}'${inner}'${wrapped[3]}` : command
    }
    if (!JUNOS_CLI_ONLY.test(command.trim())) {
        return command
    }
    let out = ''
    for (let i = 0; i < command.length; i++) {
        const char = command[i]
        if (char === '"') {
            const end = command.indexOf('"', i + 1)
            if (end < 0) {
                return command
            }
            out += command.slice(i, end + 1)
            i = end
        } else if (char === '\'') {
            const end = command.indexOf('\'', i + 1)
            const text = end < 0 ? '' : command.slice(i + 1, end)
            if (end < 0 || /["$`\\!]/.test(text)) {
                return command
            }
            out += `"${text}"`
            i = end
        } else {
            out += char
        }
    }
    return out
}

/**
 * adaptCommandForPrompt, with read-only shell filters kept outside `cli -c`:
 * `cli -c 'show lldp neighbors | no-more' | grep ae1`. `paginate` adds the
 * pagination bypass to the Junos part.
 */
export function adaptCommandWithFilters (command: string, promptLine: string, options: { variant: string, paginate?: (junos: string) => string }): { command: string, wrapped: boolean } {
    // `timeout 20 monitor traffic …` at a Junos shell: the limit is the
    // shell's, so it stays outside `cli -c`.
    const limited = /^(timeout\s+\d+[sm]?)\s+(\S.*)$/i.exec(command.trim())
    if (limited) {
        const inner = adaptCommandWithFilters(limited[2], promptLine, options)
        return { command: `${limited[1]} ${inner.command}`, wrapped: inner.wrapped }
    }
    const { variant } = options
    const isJunos = variant === 'junos' || variant === 'evo'
    const paginate = (junos: string): string => (options.paginate ?? (text => text))(isJunos ? junosQuotes(junos) : junos)
    const { junos, shell } = splitShellFilters(command)
    if (shell) {
        const inner = adaptCommandForPrompt(paginate(junos), promptLine, variant)
        if (inner.wrapped) {
            return { command: `${inner.command} ${shell}`, wrapped: true }
        }
    }
    return adaptCommandForPrompt(paginate(command), promptLine, variant)
}

/**
 * True when the terminal is showing a full-screen program: an editor (vim,
 * nano), a pager (less, man), a monitor (top, htop), or tmux / screen, which
 * draw the same way. They switch to the alternate screen, and anything typed
 * then goes to that program as keystrokes, not to the shell: in vim's normal
 * mode a command plus Enter is a run of editing commands on the open file.
 *
 * The terminal tab tracks the switch (`fullScreenProgramActive`) even when
 * "Disable alternate screen" (the default) strips it before xterm sees it;
 * xterm's own buffer type covers a tab without that property. A tab not
 * drawn yet counts as not full-screen.
 */
export function showsFullScreenProgram (tab: unknown): boolean {
    const terminal = tab as { fullScreenProgramActive?: boolean, frontend?: { xterm?: { buffer?: { active?: { type?: string } } } } } | null | undefined
    return terminal?.fullScreenProgramActive === true
        || terminal?.frontend?.xterm?.buffer?.active?.type === 'alternate'
}

/** What the agent is told when the user keeps a command out of a full-screen program. */
export const FULL_SCREEN_NOT_SENT = 'Not sent: this terminal is showing a full-screen program (an editor, pager or monitor such as vim, less or top, or tmux/screen), and the user chose not to type into it. Ask the user to leave that program (for example :q in vim, q in less or top), then run the command again.'
