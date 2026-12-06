// A Linux/FreeBSD shell prompt: `root@host:~#`, `[vrf:none] root@host:~#`,
// `user@host:/var/log$`, `root@host:~ %`, `bash-5.1#`. A Junos CLI prompt
// (`root@host>`, or `root@host#` in configuration mode) has no `:path`.
const SHELL_PROMPT = /(?:^|\s)[\w.-]+@[\w.-]+:[~/]\S*\s?[#$%]$|^-?(?:ba|z|k|c|tc)?sh(?:-[\d.]+)?[#$]$/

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
