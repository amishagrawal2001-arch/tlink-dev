export type CommandRisk = 'low' | 'medium' | 'high'

export interface CommandSafetyVerdict {
    safe: boolean
    risk: CommandRisk
    reason?: string
}

const CONFIG_START = /^(configure|conf|config|edit|set|delete|deactivate|activate|commit|rollback|save|load|clear|write|copy|restart|start\s+shell|file\s+(delete|copy|rename))\b/

const DISRUPTIVE_WORDS = /\b(reboot|reload|shutdown|poweroff|power-off|halt|zeroize|upgrade|format|erase|mkfs|wipe)\b/

// Junos/evo `request` subtrees that change system or hardware state (snapshot,
// software, FPC offline, PFE/shell execution). Checked even when a user's
// custom allowlist still contains a bare `request`.
const REQUEST_STATE_CHANGE = /^request\s+(system|chassis|pfe|shell|vmhost|routing-engine|virtual-chassis)\b/

// Read-only output filters across Junos, IOS/IOS-XE/XR, NX-OS, EOS and Linux shells.
const SAFE_PIPE_FILTERS = new Set([
    'match', 'except', 'count', 'no-more', 'display', 'last', 'trim', 'find', 'hold', 'resolve', 'compare', 'refresh',
    'include', 'exclude', 'begin', 'section', 'i', 'in', 'inc', 'incl', 'e', 'ex', 'exc', 'excl', 'b', 'be', 'beg', 's', 'sec',
    'json', 'xml', 'nz', 'grep', 'egrep', 'fgrep', 'head', 'tail', 'wc',
])

// Pipe targets that write files, send data off-box, or run programs.
const WRITING_PIPE_TARGETS = new Set([
    'save', 'append', 'tee', 'redirect', 'request', 'sh', 'bash', 'zsh', 'ksh', 'nc', 'ncat', 'netcat', 'curl', 'wget',
    'ftp', 'tftp', 'scp', 'python', 'python3', 'perl', 'ruby', 'xargs', 'awk', 'sed', 'dd',
])

const IP_WRITE_WORDS = new Set(['add', 'del', 'delete', 'set', 'flush', 'change', 'replace', 'append', 'prepend', 'exec', 'save', 'restore'])

const ETHTOOL_READ_FLAGS = new Set([
    '-i', '-S', '-k', '-a', '-c', '-g', '-l', '-m', '-d', '-e', '-T', '-n', '-x', '-P', '-h',
    '--driver', '--statistics', '--show-features', '--show-offload', '--show-pause', '--show-coalesce', '--show-ring',
    '--show-channels', '--module-info', '--dump-module-eeprom', '--register-dump', '--eeprom-dump', '--show-time-stamping',
    '--show-ntuple', '--show-rxfh-indir', '--show-rxfh', '--show-permaddr', '--show-eee', '--show-fec', '--show-priv-flags',
    '--json', '--help', '--version',
])

const DMESG_WRITE_FLAGS = new Set(['-c', '-C', '--clear', '-D', '--console-off', '-E', '--console-on', '-n', '--console-level'])

const FILE_READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'strings', 'xxd', 'od', 'grep', 'ls'])
const SENSITIVE_PATH = /\/etc\/(shadow|gshadow|sudoers)\b|\.ssh\/|\bid_(rsa|dsa|ecdsa|ed25519)\b|\.(pem|key)\b/

export const RISK_ORDER: Record<CommandRisk, number> = { low: 0, medium: 1, high: 2 }

const high = (reason: string): CommandSafetyVerdict => ({ safe: false, risk: 'high', reason })
const medium = (reason: string): CommandSafetyVerdict => ({ safe: false, risk: 'medium', reason })

interface QuoteScan {
    /** Text with quoted segments removed (quotes themselves kept). */
    outside: string
    /** Pipe-separated stages, split only on `|` outside quotes. */
    stages: string[]
    balanced: boolean
}

function scanQuotes (line: string): QuoteScan {
    let outside = ''
    let stage = ''
    const stages: string[] = []
    let quote: '"' | '\'' | null = null
    for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (ch === '\\' && quote !== '\'' && i + 1 < line.length) {
            stage += ch + line[i + 1]
            if (!quote) {
                outside += ch + line[i + 1]
            }
            i++
            continue
        }
        if (quote) {
            if (ch === quote) {
                quote = null
                outside += ch
            }
            stage += ch
            continue
        }
        if (ch === '"' || ch === '\'') {
            quote = ch
            outside += ch
            stage += ch
            continue
        }
        if (ch === '|') {
            stages.push(stage)
            stage = ''
            outside += ch
            continue
        }
        outside += ch
        stage += ch
    }
    stages.push(stage)
    return { outside, stages: stages.map(s => s.trim()), balanced: quote === null }
}

/** Case-insensitive prefix match on whole words: `ip` matches `ip link` but not `ipmitool`. */
export function matchesAllowedPrefix (command: string, prefixes: string[]): boolean {
    const normalized = command.trim().replace(/\s+/g, ' ').toLowerCase()
    return prefixes
        .map(p => p.trim().replace(/\s+/g, ' ').toLowerCase())
        .filter(Boolean)
        .some(p => normalized === p || normalized.startsWith(`${p} `))
}

function checkLinuxWriteForms (tokens: string[]): CommandSafetyVerdict | null {
    const [head, ...rest] = tokens
    const name = head.toLowerCase()
    if (name === 'ip' && rest.some(t => IP_WRITE_WORDS.has(t.toLowerCase()))) {
        return high('`ip` with a write action (add/del/set/flush/exec…) changes the system')
    }
    if (name === 'ifconfig' && rest.filter(t => !t.startsWith('-')).length > 1) {
        return high('`ifconfig` with parameters changes interface settings')
    }
    if (name === 'ethtool') {
        const writeFlag = rest.find(t => t.startsWith('-') && !ETHTOOL_READ_FLAGS.has(t) && !t.startsWith('--show-'))
        if (writeFlag) {
            return high(`\`ethtool ${writeFlag}\` changes NIC settings`)
        }
    }
    if (name === 'dmesg' && rest.some(t => DMESG_WRITE_FLAGS.has(t))) {
        return high('`dmesg` with a clear/console flag changes kernel log state')
    }
    if (FILE_READERS.has(name) && rest.some(t => SENSITIVE_PATH.test(t))) {
        return medium('Reads a file that may contain secrets')
    }
    return null
}

function checkLine (line: string, allowedPrefixes: string[]): CommandSafetyVerdict {
    // `cli -c "<junos command>"` from a Junos/evo shell: judge the inner command.
    const cliWrapped = /^cli\s+-c\s+(["'])(.*)\1$/i.exec(line)
    if (cliWrapped) {
        return checkLine(cliWrapped[2].trim(), allowedPrefixes)
    }

    // The shell expands $( ), ${ } and backticks even inside double quotes.
    if (/`|\$\(|\$\{/.test(line)) {
        return high('Contains command substitution (`…`, $( ) or ${ })')
    }

    const scan = scanQuotes(line)
    if (!scan.balanced) {
        return medium('Unbalanced quotes')
    }
    if (/;|&&|\|\||&/.test(scan.outside)) {
        return high('Chains several commands (; && || &)')
    }
    if (/[<>]/.test(scan.outside)) {
        return high('Contains < or > (a redirect or an unfilled placeholder)')
    }

    const [first, ...filters] = scan.stages
    if (!first) {
        return medium('Empty command')
    }
    for (const filter of filters) {
        const verb = (filter.split(/\s+/)[0] ?? '').toLowerCase()
        if (!verb) {
            return medium('Empty pipe stage')
        }
        if (WRITING_PIPE_TARGETS.has(verb)) {
            return high(`Pipes output into \`${verb}\`, which can write files, send data off-box, or run programs`)
        }
        if (!SAFE_PIPE_FILTERS.has(verb)) {
            return medium(`Unrecognised pipe filter \`${verb}\``)
        }
    }

    const firstLower = first.replace(/\s+/g, ' ').toLowerCase()
    if (CONFIG_START.test(firstLower)) {
        return high('Starts with a config-changing keyword')
    }
    // `show …` cannot change state (`show system reboot`, IOS `show reload`
    // only display schedules); pipes and chaining are already handled above.
    const isShow = /^(admin\s+)?show\b/.test(firstLower)
    if (!isShow && DISRUPTIVE_WORDS.test(firstLower)) {
        return high('Contains a disruptive action keyword')
    }
    if (REQUEST_STATE_CHANGE.test(firstLower)) {
        return high('`request` command that changes system or hardware state')
    }

    const linux = checkLinuxWriteForms(first.split(/\s+/))
    if (linux) {
        return linux
    }

    if (!matchesAllowedPrefix(first, allowedPrefixes)) {
        return medium('Not in allowed command prefixes')
    }
    return { safe: true, risk: 'low', reason: 'Allowlisted read-only command' }
}

// A device/shell prompt the model copied in front of a command:
// `root@la-q5130-05> `, `router1# `, `user@host:~$ `, `[root@onie ~]# `, or a
// bare `$ ` / `# ` / `> `. Requires whitespace after the prompt character,
// so `dmesg>/tmp/x` stays a redirect.
const COPIED_PROMPT = /^(?:\[[^\]\r\n]+\]|[\w.@:~/-]+)?[>#$%]\s+/

// A markdown code span at the start of a line, followed by nothing or by a
// description separator: "`show interfaces terse`: up/down summary".
const LEADING_CODE_SPAN = /^`([^`]+)`(?:\s*$|\s*[:—–(]|\s+-\s)/

/**
 * Tidy a command written by the model before it is checked and sent: take
 * the command out of a leading markdown code span, drop a copied prompt and
 * a dangling trailing `|`, line by line. Case is kept. Without this,
 * "`show version`: …" was blocked as command substitution and
 * `root@r1> show version` for its `>` — and before the safety rewrite both
 * were sent to the device verbatim.
 */
export function cleanModelCommand (command: string): string {
    return command
        .split(/\r\n|\r|\n/)
        .map(line => {
            let cleaned = line.trim()
            const span = LEADING_CODE_SPAN.exec(cleaned)
            if (span) {
                cleaned = span[1].trim()
            }
            return cleaned.replace(COPIED_PROMPT, '').replace(/\s*\|\s*$/, '').trimEnd()
        })
        .join('\n')
        .trim()
}

export interface AutoRunSettings {
    autoRunSafeCommands: boolean
    allowCommandRun: boolean
    dryRunCommandMode: boolean
    risk: CommandRisk
}

/**
 * Whether the agent may send a command without any prompt. Auto-run is an
 * opt-in on top of a manual Run, so it must also respect "Allow command run"
 * and dry-run mode — not bypass them.
 */
export function canAutoRunCommand (settings: AutoRunSettings): boolean {
    return settings.autoRunSafeCommands
        && settings.allowCommandRun
        && !settings.dryRunCommandMode
        && settings.risk === 'low'
}

/**
 * Classify a command before it is sent to a device terminal.
 *
 * Only 'low' is safe. A multi-line block is safe only if every line is,
 * and is then reported as 'medium' so it is never auto-run and always
 * confirmed.
 */
export function checkCommandSafety (command: string, allowedPrefixes: string[]): CommandSafetyVerdict {
    const lines = command.split(/\r\n|\r|\n/).map(l => l.trim()).filter(Boolean)
    if (!lines.length) {
        return medium('Empty command')
    }
    if (lines.length === 1) {
        return checkLine(lines[0], allowedPrefixes)
    }
    let worst: { verdict: CommandSafetyVerdict, line: number } | null = null
    for (let i = 0; i < lines.length; i++) {
        const verdict = checkLine(lines[i], allowedPrefixes)
        if (!verdict.safe && (!worst || RISK_ORDER[verdict.risk] > RISK_ORDER[worst.verdict.risk])) {
            worst = { verdict, line: i + 1 }
        }
    }
    if (worst) {
        return { safe: false, risk: worst.verdict.risk, reason: `Line ${worst.line}: ${worst.verdict.reason}` }
    }
    return { safe: true, risk: 'medium', reason: `Sends ${lines.length} commands; each passed the allowlist` }
}
