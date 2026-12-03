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
