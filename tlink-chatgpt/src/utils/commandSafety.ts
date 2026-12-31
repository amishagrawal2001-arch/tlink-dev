export type CommandRisk = 'low' | 'medium' | 'high'

export interface CommandSafetyVerdict {
    safe: boolean
    risk: CommandRisk
    reason?: string
}

const CHAINED = 'Chains several commands (; && || &)'
const CONFIG_KEYWORD = 'Starts with a config-changing keyword'
const CLI_SEVERAL = 'Runs several CLI commands (;)'
const NOT_ALLOWED = 'Not in allowed command prefixes'
const FILTER_NO_OPTIONS = 'output filters take no options'
const UNKNOWN_FILTER = 'Unrecognised pipe filter'
const COMPARE_DISPLAY_SET = 'Junos doesn\'t accept `| display set` after `| compare`'

const CONFIG_START = /^(configure|conf|config|edit|set|delete|deactivate|activate|commit|rollback|save|load|clear|write|copy|restart|start\s+shell|file\s+(delete|copy|rename))\b/

const DISRUPTIVE_WORDS = /\b(reboot|reload|shutdown|poweroff|power-off|halt|zeroize|upgrade|format|erase|mkfs|wipe)\b/

// Junos/evo `request` subtrees that change system or hardware state (snapshot,
// software, FPC offline, PFE/shell execution). Checked even when a user's
// custom allowlist still contains a bare `request`.
const REQUEST_STATE_CHANGE = /^request\s+(system|chassis|pfe|shell|vmhost|routing-engine|virtual-chassis)\b/

// Read-only output filters across Junos, IOS/IOS-XE/XR, NX-OS, EOS and Linux shells.
// Not `ex`: in a shell that is vim's line editor, which runs `+cmd` and `!cmd`.
const SAFE_PIPE_FILTERS = new Set([
    'match', 'except', 'count', 'no-more', 'display', 'last', 'trim', 'find', 'hold', 'resolve', 'compare', 'refresh',
    'include', 'exclude', 'begin', 'section', 'i', 'in', 'inc', 'incl', 'e', 'exc', 'excl', 'b', 'be', 'beg', 's', 'sec',
    'json', 'xml', 'nz', 'grep', 'egrep', 'fgrep', 'head', 'tail', 'wc',
])

// Pipe targets that write files, send data off-box, or run programs.
const WRITING_PIPE_TARGETS = new Set([
    'save', 'append', 'tee', 'redirect', 'request', 'sh', 'bash', 'zsh', 'ksh', 'nc', 'ncat', 'netcat', 'curl', 'wget',
    'ftp', 'tftp', 'scp', 'python', 'python3', 'perl', 'ruby', 'xargs', 'awk', 'sed', 'dd',
])

// Filters that read a pipe and take only options there; any other argument is a file to read.
const OPTION_ONLY_FILTERS = new Set(['head', 'tail', 'wc'])
const GREP_FILTERS = new Set(['grep', 'egrep', 'fgrep'])
// Options of head/tail/wc whose value is the next word.
const FILTER_VALUE_OPTIONS = new Set(['-n', '-c', '--lines', '--bytes'])
// `find` predicates that run programs, delete, or write files.
const FIND_ACTIONS = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls'])
// grep short options that take a value, and the ones that read other files.
const GREP_VALUE_SHORT = new Set(['A', 'B', 'C', 'e', 'm'])
const GREP_FILE_SHORT = new Set(['r', 'R', 'd', 'D', 'f'])
const GREP_FILE_LONG = ['file', 'recursive', 'dereference-recursive', 'include', 'exclude', 'exclude-from', 'exclude-dir', 'directories', 'devices']
const GREP_VALUE_LONG = new Set(['regexp', 'max-count', 'after-context', 'before-context', 'context', 'label', 'binary-files'])

const IP_READ_VERBS = new Set(['show', 'list', 'lst', 'ls', 'sh', 'get'])
const IP_WRITE_VERBS = ['add', 'del', 'delete', 'deleteall', 'set', 'flush', 'change', 'chg', 'replace', 'append', 'prepend', 'exec', 'save', 'restore', 'test', 'attach', 'detach']
// Objects whose first word names a sub-object: `ip xfrm state list`.
const IP_SUB_OBJECTS = new Set(['xfrm', 'mptcp', 'ioam'])

const ETHTOOL_READ_FLAGS = new Set([
    '-i', '-S', '-k', '-a', '-c', '-g', '-l', '-m', '-d', '-e', '-T', '-n', '-x', '-P', '-h',
    '--driver', '--statistics', '--show-features', '--show-offload', '--show-pause', '--show-coalesce', '--show-ring',
    '--show-channels', '--module-info', '--dump-module-eeprom', '--register-dump', '--eeprom-dump', '--show-time-stamping',
    '--show-ntuple', '--show-rxfh-indir', '--show-rxfh', '--show-permaddr', '--show-eee', '--show-fec', '--show-priv-flags',
    '--json', '--help', '--version',
])

// dmesg short options that clear the ring buffer or change console logging,
// that read a file, and that take a value.
const DMESG_WRITE_SHORT = new Set(['c', 'C', 'D', 'E', 'n'])
const DMESG_FILE_SHORT = new Set(['F', 'K'])
const DMESG_VALUE_SHORT = new Set(['f', 'l', 's'])
const DMESG_WRITE_LONG = ['--clear', '--read-clear', '--console-off', '--console-on', '--console-level']
const DMESG_FILE_LONG = ['--file', '--kmsg-file']

// Listing flags (Linux net-tools, BSD/macOS); others such as `-arp` or
// `-promisc` change the interface.
const IFCONFIG_READ_FLAGS = new Set(['-a', '-s', '-v', '-l', '-u', '-d', '-L', '-m', '-C'])

const FILE_READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'strings', 'xxd', 'od', 'grep', 'ls'])
const SENSITIVE_PATH = new RegExp([
    String.raw`\/etc\/(?:shadow|gshadow|sudoers|master\.passwd)\b`,
    String.raw`\/etc\/ssh\/ssh_host_\w*key\b`,
    String.raw`\bid_(?:rsa|dsa|ecdsa|ed25519)\b`,
    String.raw`\.(?:pem|key|p12|pfx|jks|keystore|kdbx)\b`,
    // ~/.ssh, ~/.aws/credentials, ~/.kube/config, ~/.docker/config.json, ~/.netrc, …
    String.raw`(?:^|\/)\.(?:ssh|aws|kube|docker|gnupg|azure|netrc|git-credentials|pgpass|my\.cnf|npmrc|pypirc|vault-token|env)\b`,
    String.raw`(?:^|\/)\.config\/(?:gh|gcloud|hub)\b`,
    String.raw`(?:^|\/)\.\w*_history\b`,
    String.raw`\/proc\/[^/]+\/environ\b`,
].join('|'))

// `cli -c '<junos command>'` from a Junos/evo shell, in a form whose quoted
// text reaches the CLI as written: one single-quoted string, or a
// double-quoted one without `$`, backticks, `!` or any backslash but `\"`
// (the shell passes that on as `"`). Shell filters may follow it
// (`cli -c "show version" | grep Junos`); they're judged as a pipeline.
const CLI_WRAPPED = /^cli\s+-c\s+('[^']*'|"(?:[^"\\$`!]|\\")*")(\s*\|.*)?$/i

// Stands for the CLI's output when judging the shell filters after `cli -c '…'`.
const CLI_OUTPUT = 'cli-output'

/** The text `cli` receives from `cli -c '…'` / `cli -c "…"` (CLI_WRAPPED's first group). */
function unwrapCliText (quoted: string): string {
    const text = quoted.slice(1, -1)
    return (quoted.startsWith('"') ? text.replace(/\\"/g, '"') : text).trim()
}

// Typed into a terminal, a C0 control character is a keystroke: Ctrl-U
// erases what was typed before it, so only the text after it runs. DEL and
// C1 controls act the same in some terminals. Bidi controls and zero-width
// characters make the command display differently from what is sent.
const HIDDEN_CHARACTER = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060-\u2064\u2066-\u2069\ufeff]/u
// Spaces a shell doesn't split words on, though the checks below would.
const UNUSUAL_SPACE = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/u
const BIDI_CHARACTER = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u

export const RISK_ORDER: Record<CommandRisk, number> = { low: 0, medium: 1, high: 2 }

const high = (reason: string): CommandSafetyVerdict => ({ safe: false, risk: 'high', reason })
const medium = (reason: string): CommandSafetyVerdict => ({ safe: false, risk: 'medium', reason })

function codePointLabel (ch: string): string {
    const code = ch.codePointAt(0) ?? 0
    const hex = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`
    if (code === 0x09) {
        return `${hex}, Tab`
    }
    if (code === 0x1b) {
        return `${hex}, Esc`
    }
    return code < 0x20 ? `${hex}, Ctrl-${String.fromCharCode(code + 0x40)}` : hex
}

/** Characters a terminal acts on, or that hide part of the command, outside plain line breaks. */
function checkHiddenCharacters (command: string): CommandSafetyVerdict | null {
    const hidden = HIDDEN_CHARACTER.exec(command)?.[0]
    if (hidden !== undefined) {
        const label = codePointLabel(hidden)
        if (BIDI_CHARACTER.test(hidden)) {
            return high(`Contains an invisible text-direction character (${label}): what is shown is not what would run`)
        }
        const code = hidden.codePointAt(0) ?? 0
        if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
            return high(`Contains a control character (${label}) that the terminal would act on as a keystroke`)
        }
        return high(`Contains an invisible character (${label})`)
    }
    const space = UNUSUAL_SPACE.exec(command)?.[0]
    if (space !== undefined) {
        return medium(`Contains an unusual space character (${codePointLabel(space)}); use plain spaces`)
    }
    return null
}

interface QuoteScan {
    /** Text with quoted segments removed (quotes themselves kept). */
    outside: string
    /** Text outside any quotes, escaped characters dropped. */
    unquoted: string
    /** Text the shell expands: outside single quotes, escaped characters dropped. */
    expandable: string
    /** Pipe-separated stages, split only on `|` outside quotes. */
    stages: string[]
    balanced: boolean
}

/**
 * How a shell reads quotes: POSIX shells escape with `\`; PowerShell
 * doesn't; cmd.exe doesn't, and single quotes aren't quotes there either.
 */
type QuoteRules = 'posix' | 'powershell' | 'cmd'

function scanQuotes (line: string, rules: QuoteRules = 'posix'): QuoteScan {
    const posix = rules === 'posix'
    let outside = ''
    let unquoted = ''
    let expandable = ''
    let stage = ''
    const stages: string[] = []
    let quote: '"' | '\'' | null = null
    for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (posix && ch === '\\' && quote !== '\'' && i + 1 < line.length) {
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
            } else if (quote === '"') {
                expandable += ch
            }
            stage += ch
            continue
        }
        if (ch === '"' || (ch === '\'' && rules !== 'cmd')) {
            quote = ch
            outside += ch
            stage += ch
            continue
        }
        unquoted += ch
        expandable += ch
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
    return { outside, unquoted, expandable, stages: stages.map(s => s.trim()), balanced: quote === null }
}

/**
 * The line as a local Windows terminal reads it. PowerShell doesn't escape
 * with \: `echo "\" ; Remove-Item x"` ends the quotes at \". cmd.exe
 * doesn't either, and doesn't quote with ' at all: `echo 'a & del x'` runs
 * del (a | in single quotes is left alone: in a CLI's match filter it's a
 * regex alternation far more often). cmd.exe fills in %NAME% anywhere.
 */
function windowsReadingRisk (line: string): CommandSafetyVerdict | null {
    const redirect = 'Contains < or > (a redirect or an unfilled placeholder)'
    const powershell = /\\["'$]/.test(line) ? scanQuotes(line, 'powershell') : null
    const cmd = scanQuotes(line, 'cmd')
    const powershellChained = powershell !== null && /;|&&|\|\||&/.test(powershell.outside)
    if (powershellChained || cmd.outside.includes('&')) {
        return high(CHAINED)
    }
    if (/[<>]/.test(`${powershell?.outside ?? ''}${cmd.outside}`)) {
        return high(redirect)
    }
    if (powershell && !powershell.balanced) {
        return medium('Unbalanced quotes in PowerShell and cmd.exe, where \\ isn\'t an escape')
    }
    // `\$HOME` is plain text in a POSIX shell; PowerShell fills it in.
    if (powershell && /\$[A-Za-z_{(]/.test(powershell.expandable)) {
        return medium('Uses a shell variable ($NAME), which can put a secret into the command')
    }
    if (/%[A-Za-z_][A-Za-z0-9_]*%/.test(line)) {
        return medium('Uses a Windows variable (%NAME%), which can put a secret into the command')
    }
    return null
}

/** The words a shell passes to the program: quotes removed, escapes resolved. */
function shellWords (text: string): string[] {
    const words: string[] = []
    let word = ''
    let inWord = false
    let quote: '"' | '\'' | null = null
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]
        if (quote) {
            if (ch === quote) {
                quote = null
            } else if (ch === '\\' && quote === '"' && i + 1 < text.length && '"\\$`'.includes(text[i + 1])) {
                word += text[i + 1]
                i++
            } else {
                word += ch
            }
        } else if (ch === '\\' && i + 1 < text.length) {
            word += text[i + 1]
            inWord = true
            i++
        } else if (ch === '"' || ch === '\'') {
            quote = ch
            inWord = true
        } else if (/\s/.test(ch)) {
            if (inWord) {
                words.push(word)
                word = ''
                inWord = false
            }
        } else {
            word += ch
            inWord = true
        }
    }
    if (inWord) {
        words.push(word)
    }
    return words
}

/** `/a//b/./c/../d` → `/a/b/d`, so a path can't dodge SENSITIVE_PATH. */
function normalizePath (word: string): string {
    const parts: string[] = []
    for (const part of word.split('/')) {
        if (part === '' || part === '.') {
            continue
        }
        if (part === '..' && parts.length && parts[parts.length - 1] !== '..') {
            parts.pop()
            continue
        }
        parts.push(part)
    }
    return (word.startsWith('/') ? '/' : '') + parts.join('/')
}

function mentionsSensitivePath (words: string[]): boolean {
    return words.some(word => SENSITIVE_PATH.test(word) || SENSITIVE_PATH.test(normalizePath(word)))
}

/** Case-insensitive prefix match on whole words: `ip` matches `ip link` but not `ipmitool`. */
export function matchesAllowedPrefix (command: string, prefixes: string[]): boolean {
    const normalized = command.trim().replace(/\s+/g, ' ').toLowerCase()
    return prefixes
        .map(p => p.trim().replace(/\s+/g, ' ').toLowerCase())
        .filter(Boolean)
        .some(p => normalized === p || normalized.startsWith(`${p} `))
}

/**
 * The prefixes both lists allow: where one entry extends the other
 * (`show` and `show interfaces`), the longer one.
 */
export function intersectAllowlists (first: string[], second: string[]): string[] {
    const normalize = (list: string[]): string[] => list.map(p => p.trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean)
    const others = normalize(second)
    const result = new Set<string>()
    for (const prefix of normalize(first)) {
        for (const other of others) {
            if (prefix === other || prefix.startsWith(`${other} `)) {
                result.add(prefix)
            } else if (other.startsWith(`${prefix} `)) {
                result.add(other)
            }
        }
    }
    return [...result]
}

/** The first file argument of a head/tail/wc filter, if any. */
function filterFileArgument (args: string[]): string | null {
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg === '--') {
            return i + 1 < args.length ? args[i + 1] : null
        }
        if (arg.startsWith('--files0')) {
            // wc --files0-from=FILE reads the names of files to count.
            return arg
        }
        if (FILTER_VALUE_OPTIONS.has(arg)) {
            i++
        } else if (!arg.startsWith('-') || arg === '-') {
            return arg === '-' ? null : arg
        }
    }
    return null
}

/** grep as a pipe filter: options and one pattern, nothing that reads files. */
function checkGrepFilter (verb: string, args: string[]): CommandSafetyVerdict | null {
    const fileOption = (option: string): CommandSafetyVerdict => medium(`\`${verb} ${option}\` reads files; as a pipe filter it may only search the output`)
    let pattern = false
    let operands = false
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (operands || !arg.startsWith('-') || arg === '-') {
            if (pattern) {
                return medium(`\`${verb}\` with a file argument (${arg}) reads that file; as a pipe filter it takes only a pattern`)
            }
            pattern = true
        } else if (arg === '--') {
            operands = true
        } else if (arg.startsWith('--')) {
            const [name] = arg.slice(2).split('=')
            if (GREP_FILE_LONG.some(option => option.startsWith(name))) {
                return fileOption(arg)
            }
            if (GREP_VALUE_LONG.has(name) && !arg.includes('=')) {
                i++
            }
            pattern ||= name === 'regexp'
        } else {
            for (let j = 1; j < arg.length; j++) {
                if (GREP_FILE_SHORT.has(arg[j])) {
                    return fileOption(arg)
                }
                if (GREP_VALUE_SHORT.has(arg[j])) {
                    pattern ||= arg[j] === 'e'
                    if (j === arg.length - 1) {
                        i++
                    }
                    break
                }
            }
        }
    }
    return null
}

/**
 * Arguments a read-only pipe filter may take. Several filter names are also
 * programs in a Linux or macOS shell (`find`, `head`, `grep`, `last`,
 * ImageMagick `display`/`compare`, npm `json`), where other arguments read
 * files, write them or run commands.
 */
function checkFilterArguments (words: string[]): CommandSafetyVerdict | null {
    const verb = words[0].toLowerCase()
    const args = words.slice(1)
    if (verb === 'find') {
        const action = args.find(arg => FIND_ACTIONS.has(arg))
        if (action) {
            return high(`\`find ${action}\` runs programs or changes files`)
        }
        if (args.length !== 1 || args[0].startsWith('-')) {
            return medium('`| find` takes one pattern and nothing else')
        }
        return null
    }
    if (OPTION_ONLY_FILTERS.has(verb)) {
        const file = filterFileArgument(args)
        return file === null ? null : medium(`\`${verb}\` with a file argument (${file}) reads that file; as a pipe filter it takes only options`)
    }
    if (GREP_FILTERS.has(verb)) {
        return checkGrepFilter(verb, args)
    }
    const option = args.find(arg => /^[-+]./.test(arg))
    if (option) {
        return medium(`\`${verb} ${option}\`: ${FILTER_NO_OPTIONS}`)
    }
    if (verb === 'compare' && args.length > 2) {
        return medium('`| compare` takes `rollback <n>` or one file')
    }
    return null
}

/** iproute2: low only for `ip [options] <object> [show|list|get …]`. */
function checkIp (args: string[]): CommandSafetyVerdict | null {
    // iproute2 accepts any prefix of an option name: `-b` is -batch, `-fo` -force.
    const abbreviates = (option: string, full: string, minLength: number): boolean => option.length >= minLength && full.startsWith(option)
    let i = 0
    while (i < args.length && args[i].startsWith('-')) {
        const option = args[i].replace(/^--/, '-')
        if (abbreviates(option, '-batch', 2) || abbreviates(option, '-force', 3)) {
            return high('`ip -batch` runs `ip` commands from a file')
        }
        const takesValue = abbreviates(option, '-family', 2) || abbreviates(option, '-netns', 2)
            || abbreviates(option, '-loops', 2) || abbreviates(option, '-rcvbuf', 3)
        i += takesValue ? 2 : 1
    }
    if (i >= args.length) {
        return null
    }
    const object = args[i].toLowerCase()
    let verbAt = i + 1
    if (IP_SUB_OBJECTS.has(object)) {
        verbAt++
    }
    if (verbAt >= args.length) {
        return null
    }
    const verb = args[verbAt].toLowerCase()
    if (object.length >= 2 && 'monitor'.startsWith(object)) {
        return args.slice(i + 1).some(arg => arg.toLowerCase() === 'file') ? medium('`ip monitor file` reads a file') : null
    }
    if (IP_READ_VERBS.has(verb)) {
        return null
    }
    // A prefix of a write verb is that verb: `ip link s` is `ip link set`.
    if (IP_WRITE_VERBS.some(write => write.startsWith(verb))) {
        return high(`\`ip ${object} ${verb}\` changes the system (only show, list and get are read-only)`)
    }
    return medium(`\`ip ${object} ${verb}\`: only show, list and get are known to be read-only`)
}

function checkDmesg (args: string[]): CommandSafetyVerdict | null {
    const clears = (option: string): CommandSafetyVerdict => high(`\`dmesg ${option}\` clears the kernel log or changes console logging`)
    const readsFile = (option: string): CommandSafetyVerdict => medium(`\`dmesg ${option}\` reads a file`)
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]
        if (arg.startsWith('--')) {
            // getopt accepts an unambiguous prefix: `--cl` is --clear.
            const [name] = arg.split('=')
            if (name.length >= 4 && DMESG_WRITE_LONG.some(option => option.startsWith(name))) {
                return clears(arg)
            }
            if (name.length >= 4 && DMESG_FILE_LONG.some(option => option.startsWith(name))) {
                return readsFile(arg)
            }
        } else if (arg.startsWith('-')) {
            // A cluster such as -cT: each letter is an option until one takes a value.
            for (let j = 1; j < arg.length; j++) {
                if (DMESG_WRITE_SHORT.has(arg[j])) {
                    return clears(arg)
                }
                if (DMESG_FILE_SHORT.has(arg[j])) {
                    return readsFile(arg)
                }
                if (DMESG_VALUE_SHORT.has(arg[j])) {
                    if (j === arg.length - 1) {
                        i++
                    }
                    break
                }
            }
        }
    }
    return null
}

/** Write forms of the Linux tools on the shell-based allowlists. */
function checkLinuxWriteForms (words: string[]): CommandSafetyVerdict | null {
    const [head, ...rest] = words
    const name = head.toLowerCase()
    if (name === 'ip') {
        return checkIp(rest)
    }
    if (name === 'ifconfig') {
        const option = rest.find(t => t.startsWith('-') && !IFCONFIG_READ_FLAGS.has(t))
        if (option !== undefined || rest.filter(t => !t.startsWith('-')).length > 1) {
            return high('`ifconfig` with parameters changes interface settings')
        }
    }
    if (name === 'ethtool') {
        const writeFlag = rest.find(t => t.startsWith('-') && !ETHTOOL_READ_FLAGS.has(t) && !t.startsWith('--show-'))
        if (writeFlag) {
            return high(`\`ethtool ${writeFlag}\` changes NIC settings`)
        }
    }
    if (name === 'dmesg') {
        return checkDmesg(rest)
    }
    return null
}

/** Reads of secret files, or file names a shell would expand to one. */
function checkFileReads (stages: string[][]): CommandSafetyVerdict | null {
    for (const words of stages) {
        const name = words[0].toLowerCase()
        if (mentionsSensitivePath(words)) {
            return medium(FILE_READERS.has(name) ? 'Reads a file that may contain secrets' : 'Names a file that may contain secrets')
        }
        if (FILE_READERS.has(name) && name !== 'grep' && words.slice(1).some(word => /[*?[{]/.test(word))) {
            return medium(`\`${name}\` with a wildcard or {…} in a file name can reach a file that holds secrets`)
        }
    }
    return null
}

// `timeout 20 <command>`: a time limit, so a command that doesn't end on its
// own (a packet capture waiting for frames that never come) can't hold the
// terminal. Only a duration is allowed; the command is judged on its own.
const TIME_LIMITED = /^timeout\s+(\d{1,4})([sm]?)\s+(\S.*)$/i
const MAX_TIME_LIMIT_S = 300

// IOS, IOS XE, EOS and NX-OS filters whose pattern is a regular expression,
// with their abbreviations: `| include Up|IP` lists alternatives there.
const REGEX_FILTERS = new Set(['include', 'exclude', 'begin', 'section', 'i', 'in', 'inc', 'incl', 'e', 'exc', 'excl', 'b', 'be', 'beg', 's', 'sec'])
const ALTERNATIVE = /^[\w.:/^$*-]+$/

/**
 * At a device CLI, for checking only: `show x | include Up|IP` →
 * `show x | include "Up|IP"`. A `|` with no space on either side, inside a
 * regex filter's one-word pattern, is part of the pattern there; a shell
 * would run `IP`, so this is never used for a shell. A word that names a
 * filter or a writing target stays its own stage.
 */
function joinFilterAlternation (line: string): string {
    const pipes: number[] = []
    let quote = ''
    for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (quote) {
            quote = ch === quote ? '' : quote
        } else if (ch === '"' || ch === '\'') {
            quote = ch
        } else if (ch === '|') {
            if (line[i + 1] === '|' || line[i - 1] === '|') {
                return line
            }
            pipes.push(i)
        }
    }
    if (quote || pipes.length < 2) {
        return line
    }
    const bounds = [-1, ...pipes, line.length]
    const stages = bounds.slice(0, -1).map((start, i) => line.slice(start + 1, bounds[i + 1]))
    const glued = (pipe: number): boolean => /\S/.test(line[pipe - 1] ?? '') && /\S/.test(line[pipe + 1] ?? '')
    const out: string[] = [stages[0]]
    for (let i = 1; i < stages.length; i++) {
        const words = stages[i].trim().split(/\s+/)
        const [lead] = /^\s*/.exec(stages[i])!
        if (words.length !== 2 || !REGEX_FILTERS.has(words[0].toLowerCase()) || !ALTERNATIVE.test(words[1])) {
            out.push(stages[i])
            continue
        }
        const alternatives = [words[1]]
        let next = i + 1
        while (next < stages.length && glued(pipes[next - 1]) && ALTERNATIVE.test(stages[next].trimEnd()) &&
            !SAFE_PIPE_FILTERS.has(stages[next].trimEnd().toLowerCase()) && !WRITING_PIPE_TARGETS.has(stages[next].trimEnd().toLowerCase())) {
            alternatives.push(stages[next].trimEnd())
            next++
        }
        const trailing = next > i + 1 ? stages[next - 1].slice(stages[next - 1].trimEnd().length) : stages[i].slice(stages[i].trimEnd().length)
        out.push(`${lead}${words[0]} ${alternatives.length > 1 ? `"${alternatives.join('|')}"` : words[1]}${trailing}`)
        i = next - 1
    }
    return out.join('|')
}

function checkLine (line: string, allowedPrefixes: string[], options: CommandSafetyOptions = {}): CommandSafetyVerdict {
    const limited = TIME_LIMITED.exec(line)
    if (limited) {
        const seconds = Number(limited[1]) * (limited[2].toLowerCase() === 'm' ? 60 : 1)
        return seconds >= 1 && seconds <= MAX_TIME_LIMIT_S
            ? checkLine(limited[3], allowedPrefixes, options)
            : medium(`A time limit must be 1 to ${MAX_TIME_LIMIT_S} seconds`)
    }
    if (options.deviceCli) {
        line = joinFilterAlternation(line)
    }
    // `cli -c '<junos command>'` from a Junos/evo shell: the wrapper passes
    // the quoted text through unchanged, so judge that text as a command.
    const cliWrapped = CLI_WRAPPED.exec(line)
    if (cliWrapped) {
        const cliText = unwrapCliText(cliWrapped[1])
        // The CLI runs `a; b` as two commands, quotes or not.
        if (cliText.includes(';')) {
            return high(CLI_SEVERAL)
        }
        const inner = checkLine(cliText, allowedPrefixes)
        if (!cliWrapped[2] || !inner.safe) {
            return inner
        }
        // `| grep …` after it runs in the shell, on the CLI's output.
        const filters = checkLine(`${CLI_OUTPUT} ${cliWrapped[2].trim()}`, [...allowedPrefixes, CLI_OUTPUT])
        return filters.safe ? inner : filters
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
        return high(CHAINED)
    }
    if (/[<>]/.test(scan.outside)) {
        return high('Contains < or > (a redirect or an unfilled placeholder)')
    }
    // As a local Windows terminal reads it (windowsReadingRisk); its
    // medium verdicts wait until nothing high is found.
    const windows = windowsReadingRisk(line)
    if (windows?.risk === 'high') {
        return windows
    }
    // zsh runs code from glob qualifiers on any word: `/tmp(e:'cmd':)`.
    if (/[()]/.test(scan.unquoted)) {
        return high('Contains ( or ) outside quotes, which a shell can use to run commands')
    }
    // Both spell out arguments the checks below can't see: `dmesg {-c,}` and
    // `dmesg $'-\x63'` both run `dmesg -c`.
    if (/[{}]/.test(scan.unquoted)) {
        return high('Contains { or } outside quotes, which the shell expands into other arguments')
    }
    if (/\$['"]/.test(scan.outside)) {
        return high('Contains $\'…\' quoting, which can spell out any text')
    }

    const [first, ...filters] = scan.stages
    if (!first) {
        return medium('Empty command')
    }
    const stageWords = scan.stages.map(shellWords)
    let filterVerdict: CommandSafetyVerdict | null = null
    let compared = false
    for (const [index, filter] of filters.entries()) {
        const words = stageWords[index + 1]
        if (!words.length) {
            return medium('Empty pipe stage')
        }
        const verb = words[0].toLowerCase()
        if (WRITING_PIPE_TARGETS.has(verb)) {
            return high(`Pipes output into \`${verb}\`, which can write files, send data off-box, or run programs`)
        }
        compared ||= verb === 'compare'
        // A syntax error on the device, not a risk; caught here so the model gets the form that works.
        const displaySet = compared && verb === 'display' && words[1]?.toLowerCase() === 'set'
        const verdict = displaySet
            ? medium(COMPARE_DISPLAY_SET)
            : SAFE_PIPE_FILTERS.has(verb) ? checkFilterArguments(words) : medium(`Unrecognised pipe filter \`${filter.split(/\s+/)[0]}\``)
        if (verdict?.risk === 'high') {
            return verdict
        }
        filterVerdict ??= verdict
    }

    const firstLower = first.replace(/\s+/g, ' ').toLowerCase()
    if (CONFIG_START.test(firstLower)) {
        return high(CONFIG_KEYWORD)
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

    const linux = checkLinuxWriteForms(stageWords[0])
    if (linux?.risk === 'high') {
        return linux
    }
    if (filterVerdict) {
        return filterVerdict
    }
    if (linux) {
        return linux
    }
    // `$GITHUB_TOKEN.evil.example` puts a secret into a DNS lookup; zsh
    // also has `$=name`, `$~name`, `$^name`, `$+name` and `$#name`. A regex
    // anchor (`match "down$"`) is left alone.
    if (/\$[=~^+#]*[A-Za-z_{(]/.test(scan.expandable)) {
        return medium('Uses a shell variable ($NAME), which can put a secret into the command')
    }
    if (windows) {
        return windows
    }
    if (/![^\s]/.test(scan.expandable)) {
        return medium('Contains `!` history expansion, which can insert an earlier command')
    }
    const fileRead = checkFileReads(stageWords)
    if (fileRead) {
        return fileRead
    }

    if (!matchesAllowedPrefix(first, allowedPrefixes)) {
        return medium(NOT_ALLOWED)
    }
    return { safe: true, risk: 'low', reason: 'Allowlisted read-only command' }
}

// A device/shell prompt the model copied in front of a command:
// `root@qfx-01> `, `router1# `, `user@host:~$ `, `[root@onie ~]# `, or a
// bare `$ ` / `> ` / `% `. Requires whitespace after the prompt character,
// so `dmesg>/tmp/x` stays a redirect. A bare `# ` isn't taken for a prompt:
// at the start of a line it's a comment.
const COPIED_PROMPT = /^(?:(?:\[[^\]\r\n]+\]|[\w.@:~/-]+)[>#$%]|[>$%])\s+/

// A comment line in a shell or PowerShell block (`# Get the current date`,
// `#!/bin/bash`) starts with `#`. Read as a copied root prompt it lost its
// `#` and the rest ran as a command: PowerShell got `Get the current date`,
// and bash would have run `# rm -rf build` as written.

// A markdown code span at the start of a line, followed by nothing, by a
// description separator ("`show interfaces terse`: up/down summary",
// "`show lacp statistics interfaces ae1`, to recheck the count"), or by
// a prose explanation ("`show chassis hardware` to see which ports have
// optics"). Prose means at least two words, the first all letters, and no
// shell metacharacters or further code spans, so "`id` --foo" and
// "`id` foo" stay as written and are blocked as substitution.
const LEADING_CODE_SPAN = /^`([^`]+)`(?:\s*$|\s*[:—–(,]|\.(?:\s|$)|\s+-\s|\s+[A-Za-z]+\s+[^\s|&;$<>`\\][^|&;$<>`\\]*$)/

/**
 * Tidy a command written by the model before it is checked and sent: drop
 * comment lines, take the command out of a leading markdown code span, drop
 * a copied prompt and a dangling trailing `|`, line by line. Case is kept.
 * Without this, "`show version`: …" was blocked as command substitution and
 * `root@r1> show version` for its `>` — and before the safety rewrite both
 * were sent to the device verbatim. A block of only comments comes back
 * empty: nothing to run.
 */
export function cleanModelCommand (command: string): string {
    return command
        .split(/\r\n|\r|\n/)
        .filter(line => !line.trim().startsWith('#'))
        .map(line => {
            let cleaned = line.trim()
            const span = LEADING_CODE_SPAN.exec(cleaned)
            if (span) {
                cleaned = span[1].trim()
            }
            cleaned = cleaned.replace(COPIED_PROMPT, '').trimEnd()
            return cleaned.endsWith('|') ? cleaned.slice(0, -1).trimEnd() : cleaned
        })
        .join('\n')
        .trim()
}

// Two or more code spans joined by a comma, "and", "or", "then"…:
// "`show lacp statistics interfaces ae1` and `show interfaces et-0/0/0`".
const CODE_SPAN_LIST = /^`[^`]+`(?:\s*(?:,\s*(?:(?:and|or|then)\s*)?|(?:;|\/|\+|&|and|or|then|plus)\s*)`[^`]+`)+/i
// What may follow the list: nothing, a description separator, or prose.
const AFTER_CODE_SPAN_LIST = /^(?:\s*$|\s*[:—–(,;]|\.(?:\s|$)|\s+-\s|\s+[A-Za-z])/

/**
 * Split a suggested line that lists several commands, each in its own code
 * span ("`a` and `b`, each run twice"), into those commands. Any other line
 * comes back as it is, in a list of one. Without this the whole sentence was
 * one card, blocked as command substitution for its backticks.
 */
export function splitCodeSpanCommands (line: string): string[] {
    const trimmed = line.trim()
    const list = CODE_SPAN_LIST.exec(trimmed)
    if (!list || !AFTER_CODE_SPAN_LIST.test(trimmed.slice(list[0].length))) {
        return [line]
    }
    return [...list[0].matchAll(/`([^`]+)`/g)].map(span => span[1].trim()).filter(Boolean)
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

export interface CommandSafetyOptions {
    /**
     * The terminal sits at a network device's own CLI prompt (IOS, EOS,
     * NX-OS, Junos), not a shell: a pipe stage there can only be an output
     * filter, never a program. Only for a check made just before typing.
     */
    deviceCli?: boolean
}

/**
 * Classify a command before it is sent to a device terminal.
 *
 * Only 'low' is safe. A multi-line block is safe only if every line is,
 * and is then reported as 'medium' so it is never auto-run and always
 * confirmed.
 */
export function checkCommandSafety (command: string, allowedPrefixes: string[], options: CommandSafetyOptions = {}): CommandSafetyVerdict {
    const hidden = checkHiddenCharacters(command)
    if (hidden) {
        return hidden
    }
    const lines = command.split(/\r\n|\r|\n/).map(l => l.trim()).filter(Boolean)
    if (!lines.length) {
        return medium('Empty command')
    }
    if (lines.length === 1) {
        return checkLine(lines[0], allowedPrefixes, options)
    }
    let worst: { verdict: CommandSafetyVerdict, line: number } | null = null
    for (let i = 0; i < lines.length; i++) {
        const verdict = checkLine(lines[i], allowedPrefixes, options)
        if (!verdict.safe && (!worst || RISK_ORDER[verdict.risk] > RISK_ORDER[worst.verdict.risk])) {
            worst = { verdict, line: i + 1 }
        }
    }
    if (worst) {
        return { safe: false, risk: worst.verdict.risk, reason: `Line ${worst.line}: ${worst.verdict.reason}` }
    }
    return { safe: true, risk: 'medium', reason: `Sends ${lines.length} commands; each passed the allowlist` }
}

// One pipe stage's words, quoted parts kept as written.
const STAGE_WORD = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g

/** A pipeline's stages, split on `|` outside quotes; null if it has `||` or an open quote. */
function splitStages (line: string): string[] | null {
    const stages: string[] = []
    let quote = ''
    let start = 0
    for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (quote) {
            quote = ch === quote ? '' : quote
        } else if (ch === '"' || ch === '\'') {
            quote = ch
        } else if (ch === '|') {
            if (line[i + 1] === '|') {
                return null
            }
            stages.push(line.slice(start, i).trim())
            start = i + 1
        }
    }
    if (quote) {
        return null
    }
    stages.push(line.slice(start).trim())
    return stages
}

/** `show x | match -i y` → `show x | match y`: options dropped from the filters that take none. */
function dropFilterOptions (line: string): string | null {
    const stages = splitStages(line)
    if (!stages || stages.length < 2) {
        return null
    }
    const out = stages.map((stage, index) => {
        const words = stage.match(STAGE_WORD) ?? []
        const verb = (words[0] ?? '').toLowerCase()
        if (!index || !SAFE_PIPE_FILTERS.has(verb) || verb === 'find' || OPTION_ONLY_FILTERS.has(verb) || GREP_FILTERS.has(verb)) {
            return stage
        }
        const kept = words.filter((word, i) => !i || !/^[-+]./.test(word))
        if (kept.length === words.length) {
            return stage
        }
        // Nothing but options (`| match -port`): drop the filter, not leave `| match`.
        return kept.length === 1 && words.length > 1 ? '' : kept.join(' ')
    })
    return out.some((stage, index) => stage !== stages[index]) ? out.filter(Boolean).join(' | ') : null
}

// Filters whose argument is a pattern that can list alternatives with `|`.
const ALTERNATION_FILTERS = new Set(['match', 'except'])

/** `show x | match A|B` → `show x | match "A|B"`; null when the command isn't that mistake. */
export function quotedAlternation (command: string): string | null {
    const stages = splitStages(command.trim())
    if (!stages) {
        return null
    }
    for (let i = 1; i < stages.length - 1; i++) {
        const [verb, pattern, ...extra] = stages[i].split(/\s+/)
        if (!ALTERNATION_FILTERS.has(verb.toLowerCase()) || !pattern || extra.length || !/^[\w.:/-]+$/.test(pattern)) {
            continue
        }
        let end = i + 1
        while (end < stages.length && /^[\w.:/-]+$/.test(stages[end]) && !SAFE_PIPE_FILTERS.has(stages[end].toLowerCase()) && !WRITING_PIPE_TARGETS.has(stages[end].toLowerCase())) {
            end++
        }
        if (end > i + 1) {
            const alternatives = [pattern, ...stages.slice(i + 1, end)].join('|')
            return [...stages.slice(0, i), `${verb} "${alternatives}"`, ...stages.slice(end)].join(' | ')
        }
    }
    return null
}

/** `show configuration | compare rollback 1 | display set` → the same without `| display set`; null if it has none. */
export function withoutDisplaySetAfterCompare (command: string): string | null {
    const stages = splitStages(command.trim())
    if (!stages) {
        return null
    }
    const compareAt = stages.findIndex((stage, index) => index && /^compare\b/i.test(stage))
    if (compareAt < 0) {
        return null
    }
    const kept = stages.filter((stage, index) => index <= compareAt || !/^display\s+set$/i.test(stage))
    return kept.length < stages.length ? kept.join(' | ') : null
}

/**
 * The command with the options removed from output filters that take none
 * (`| match -i x` → `| match x`), inside `cli -c '…'` too; null if there is
 * nothing to remove.
 */
export function withoutFilterOptions (command: string): string | null {
    const line = command.trim()
    const wrapped = CLI_WRAPPED.exec(line)
    if (!wrapped) {
        return dropFilterOptions(line)
    }
    const inner = dropFilterOptions(unwrapCliText(wrapped[1]))
    const tail = wrapped[2] ? wrapped[2] : ''
    return inner && !inner.includes('\'') ? `cli -c '${inner}'${tail}` : null
}

/** The command was blocked for starting with a configuration keyword (configure, set, commit…). */
export function isConfigKeywordVerdict (verdict: CommandSafetyVerdict): boolean {
    return verdict.reason === CONFIG_KEYWORD
}

/**
 * What a model should do instead of a blocked command, or undefined. The
 * model isn't told the allowlist up front; without this it guesses.
 */
export function blockedCommandHint (verdict: CommandSafetyVerdict, allowedPrefixes: string[], command = ''): string | undefined {
    // A small model resends `| match -i x` as it is unless told the fix.
    if (verdict.reason?.endsWith(FILTER_NO_OPTIONS)) {
        const fixed = withoutFilterOptions(command)
        return fixed && checkCommandSafety(fixed, allowedPrefixes).safe
            ? `Output filters take no options here (Junos \`match\` already ignores case). Run it without them: ${fixed}`
            : 'Output filters take no options here (Junos `match` already ignores case). Send the command without them.'
    }
    if (verdict.reason === COMPARE_DISPLAY_SET) {
        const fixed = withoutDisplaySetAfterCompare(command)
        return fixed && checkCommandSafety(fixed, allowedPrefixes).safe
            ? `\`| compare\` shows the differences as + and - lines in the configuration's own format; \`| display set\` can't follow it. Run: ${fixed}`
            : '`| compare` shows the differences as + and - lines in the configuration\'s own format; `| display set` can\'t follow it. Send the command without `| display set`.'
    }
    // `| match Critical|Warning`: the second word reads as another filter.
    if (verdict.reason?.startsWith(UNKNOWN_FILTER)) {
        const fixed = quotedAlternation(command)
        if (fixed && checkCommandSafety(fixed, allowedPrefixes).safe) {
            return `To match any of several words, put the pattern in double quotes: ${fixed}`
        }
    }
    if (verdict.reason === CHAINED || verdict.reason === CLI_SEVERAL) {
        return 'Send each command as its own call; several calls in one turn run in order.'
    }
    if (verdict.reason === CONFIG_KEYWORD) {
        return 'Configuration can\'t be applied from here. Give the user the configuration lines in a text code block to review and apply themselves.'
    }
    if (verdict.reason === NOT_ALLOWED) {
        const list = allowedPrefixes.map(prefix => prefix.trim()).filter(Boolean)
        return list.length
            ? `Commands run here only if they start with one of: ${list.join(', ')} (inside cli -c "…" too). Use one of those, or give the user the command to run themselves.`
            : 'No commands are allowed to run here. Give the user the command to run themselves.'
    }
    return undefined
}
