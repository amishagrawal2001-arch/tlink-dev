/**
 * Hints for an MCP server that couldn't log in to a device.
 *
 * A network MCP server (Juniper's junos-mcp-server, for one) logs in to each
 * device on its own, with credentials from its own configuration, not
 * through the user's terminal sessions. When a device refused that login,
 * the user and the model saw only `ConnectAuthError(r1)` and guessed at the
 * cause. These helpers spot such a failure in a tool result and say what to
 * fix; for the Juniper server they also build the device commands that add
 * the server's SSH key.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import type { AgentTrailHint } from '../utils/agentProgress'

export interface McpLoginFailure {
    /** The device, as the call named it (or the host the error named); '' when unknown. */
    device: string
}

/** PyEZ's exception for a refused login, as junos-mcp-server prints it: `ConnectAuthError(r1)`. */
const PYEZ_AUTH_ERROR = /\bConnectAuthError\(([^)\s]*)\)/g

/**
 * How other servers word a refused login. Device output (a log line) can say
 * the same, so this counts only when the server marks the result an error.
 */
const GENERIC_AUTH_ERROR = /authentication failed|permission denied \((?:publickey|password|keyboard-interactive)|AuthenticationException/i

const DEVICE_ARG_KEYS = ['router_name', 'device', 'device_name', 'hostname', 'host']

function deviceFromArgs (args: Record<string, any>): string {
    for (const key of DEVICE_ARG_KEYS) {
        if (typeof args[key] === 'string' && args[key].trim()) {
            return args[key].trim()
        }
    }
    return ''
}

function unique (failures: McpLoginFailure[]): McpLoginFailure[] {
    const seen = new Set<string>()
    return failures.filter(failure => {
        if (seen.has(failure.device)) {
            return false
        }
        seen.add(failure.device)
        return true
    })
}

function parseJson (text: string): any {
    try {
        return JSON.parse(text)
    } catch {
        return null
    }
}

/** A junos-mcp-server batch result: `{ summary, results: [{ router_name, status, output }] }`. */
function batchFailures (output: string): McpLoginFailure[] | null {
    const parsed = output.trimStart().startsWith('{') ? parseJson(output) : null
    if (!Array.isArray(parsed?.results)) {
        return null
    }
    const failures: McpLoginFailure[] = []
    for (const item of parsed.results) {
        if (item?.status !== 'success' && typeof item?.output === 'string' && new RegExp(PYEZ_AUTH_ERROR.source).test(item.output)) {
            failures.push({ device: typeof item.router_name === 'string' ? item.router_name : '' })
        }
    }
    return failures
}

/** The devices whose login an MCP tool result reports as refused. */
export function findMcpLoginFailures (output: string, isError: boolean, args: Record<string, any> = {}): McpLoginFailure[] {
    const text = output
    const batch = batchFailures(text)
    if (batch) {
        return unique(batch)
    }
    const hosts = [...text.matchAll(PYEZ_AUTH_ERROR)].map(match => match[1])
    const named = deviceFromArgs(args)
    if (hosts.length) {
        return unique(named ? [{ device: named }] : hosts.map(device => ({ device })))
    }
    if (isError && GENERIC_AUTH_ERROR.test(text)) {
        return [{ device: named }]
    }
    return []
}

/** Juniper's junos-mcp-server (`jmcp.py`), by the name it reports or the command that starts it. */
export function isJunosMcpServer (server: { transport: string, command: string }, serverName = ''): boolean {
    return /^jmcp\b/i.test(serverName.trim()) || server.transport === 'stdio' && /\bjmcp[\w-]*\.py\b/.test(server.command)
}

/** Words of a POSIX shell command: quotes and backslashes resolved; `&&`, `;`, `|` kept as words. */
export function splitShellWords (command: string): string[] {
    const words: string[] = []
    let word = ''
    let inWord = false
    let quote: '\'' | '"' | null = null
    const flush = (): void => {
        if (inWord) {
            words.push(word)
        }
        word = ''
        inWord = false
    }
    for (let i = 0; i < command.length; i++) {
        const char = command[i]
        if (quote) {
            if (char === quote) {
                quote = null
            } else if (char === '\\' && quote === '"' && i + 1 < command.length) {
                word += command[++i]
            } else {
                word += char
            }
            continue
        }
        if (char === '\'' || char === '"') {
            quote = char
            inWord = true
        } else if (char === '\\' && i + 1 < command.length) {
            word += command[++i]
            inWord = true
        } else if (/\s/.test(char)) {
            flush()
        } else if (char === ';' || char === '|' || char === '&') {
            flush()
            const pair = command[i + 1] === char && char !== ';' ? char + char : char
            words.push(pair)
            i += pair.length - 1
        } else {
            word += char
            inWord = true
        }
    }
    flush()
    return words
}

function expandHome (value: string, home: string): string {
    return value === '~' ? home : value.startsWith('~/') ? path.join(home, value.slice(2)) : value
}

/**
 * The device file a junos-mcp-server command loads: its `-f` /
 * `--device-mapping` (default `devices.json`), relative to the directory it
 * runs in: AI Chat starts commands in the home folder, and a leading
 * `cd <dir> &&` moves that.
 */
export function junosDevicesFile (command: string, home = os.homedir()): string {
    const words = splitShellWords(command)
    let dir = home
    let file = 'devices.json'
    for (let i = 0; i < words.length; i++) {
        const word = words[i]
        if (word === 'cd' && words[i + 1] && !/^(?:&&|;|\|\|?|&)$/.test(words[i + 1])) {
            dir = path.resolve(dir, expandHome(words[i + 1], home))
        } else if ((word === '-f' || word === '--device-mapping') && words[i + 1]) {
            file = words[i + 1]
        } else if (word.startsWith('--device-mapping=')) {
            file = word.slice('--device-mapping='.length)
        }
    }
    return path.resolve(dir, expandHome(file, home))
}

const JUNOS_USER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const PUBLIC_KEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))\s+([A-Za-z0-9+/]+={0,3})(?:\s|$)/
const JUNOS_KEY_STATEMENT: Record<string, string> = {
    'ssh-ed25519': 'ssh-ed25519',
    'ssh-rsa': 'ssh-rsa',
    'ecdsa-sha2-nistp256': 'ssh-ecdsa',
    'ecdsa-sha2-nistp384': 'ssh-ecdsa',
    'ecdsa-sha2-nistp521': 'ssh-ecdsa',
}

/**
 * The Junos configuration-mode lines that add `publicKey` (an OpenSSH
 * `.pub` line) to `user`'s logins: root-authentication for root. Only the
 * key type and body are used (not the comment), and both they and the user
 * name are checked, since the lines get typed into a device's CLI.
 */
export function junosAddKeyCommands (user: string, publicKey: string): string[] | null {
    const match = PUBLIC_KEY.exec(publicKey.trim())
    if (!match || !JUNOS_USER.test(user)) {
        return null
    }
    const key = `"${match[1]} ${match[2]}"`
    const statement = JUNOS_KEY_STATEMENT[match[1]]
    const set = user === 'root'
        ? `set system root-authentication ${statement} ${key}`
        : `set system login user ${user} authentication ${statement} ${key}`
    return ['configure', set, 'commit and-quit']
}

/**
 * What to type for `commands` (from junosAddKeyCommands) into a device's
 * terminal: line by line at the Junos CLI; as one `cli -c '…'` at the shell
 * a root login lands in, where `configure` isn't a command.
 */
export function junosTypedLines (commands: string[], atShell: boolean): string[] {
    return atShell && commands.every(line => !line.includes('\'')) ? [`cli -c '${commands.join('; ')}'`] : commands
}

export interface JunosDeviceLogin {
    devicesFile: string
    /** The device's name in the file. */
    name: string
    /** Its address (`ip`). */
    host: string
    user: string
    auth: 'ssh_key' | 'password' | 'unknown'
    keyPath?: string
    /** The lines that add the key, when its `.pub` file could be read. */
    commands?: string[]
}

export interface ReadLoginOptions {
    readFile?: (file: string) => string
    home?: string
}

function readText (readFile: (file: string) => string, file: string): string | null {
    try {
        return readFile(file)
    } catch {
        return null
    }
}

/** What junos-mcp-server logs in to `device` with, from its device file. Null when it can't be read. */
export function readJunosDeviceLogin (command: string, device: string, options: ReadLoginOptions = {}): JunosDeviceLogin | null {
    const readFile = options.readFile ?? ((file: string) => fs.readFileSync(file, 'utf8'))
    const home = options.home ?? os.homedir()
    const devicesFile = junosDevicesFile(command, home)
    const devices: unknown = parseJson(readText(readFile, devicesFile) ?? '')
    if (!devices || typeof devices !== 'object' || Array.isArray(devices)) {
        return null
    }
    const map = devices as Record<string, any>
    const name = device in map ? device : Object.keys(map).find(key => map[key]?.ip === device)
    const entry = name ? map[name] : null
    if (!name || !entry || typeof entry !== 'object') {
        return null
    }
    const user = typeof entry.username === 'string' ? entry.username : ''
    const auth = entry.auth?.type === 'ssh_key' ? 'ssh_key' : entry.auth?.type === 'password' || 'password' in entry ? 'password' : 'unknown'
    const login: JunosDeviceLogin = { devicesFile, name, host: typeof entry.ip === 'string' ? entry.ip : '', user, auth }
    if (auth === 'ssh_key' && typeof entry.auth.private_key_path === 'string') {
        login.keyPath = path.resolve(home, expandHome(entry.auth.private_key_path, home))
        // No .pub next to the key: no commands, and the hint says so.
        const publicKey = readText(readFile, `${login.keyPath}.pub`)
        const commands = publicKey === null ? null : junosAddKeyCommands(user, publicKey)
        if (commands) {
            login.commands = commands
        }
    }
    return login
}

function tildePath (file: string, home: string): string {
    return file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file
}

/** The card's text, and what the model is told the server logged in with. */
function describeRefusal ({ server, device, junos, login, home }: { server: string, device: string, junos: boolean, login: JunosDeviceLogin | null, home: string }): { text: string, credentials: string } {
    const refused = `${device} refused the "${server}" MCP server's login.`
    const own = 'The server logs in on its own, not through your terminal or this chat'
    if (junos && login?.auth === 'ssh_key' && login.keyPath) {
        const key = tildePath(login.keyPath, home)
        return {
            credentials: ` (user ${login.user}, SSH key ${key})`,
            text: login.commands
                ? `${refused} ${own}: it uses ${login.user} with the SSH key ${key}, so that key has to be added to the device. Paste these lines at the device's CLI, or type them into its terminal:`
                : `${refused} ${own}: it uses ${login.user} with the SSH key ${key}. Add that key's public half to the device (${key}.pub wasn't found, so the commands can't be filled in).`,
        }
    }
    if (junos && login?.auth === 'password') {
        return {
            credentials: ` (user ${login.user}, password)`,
            text: `${refused} ${own}: it uses ${login.user} with the password in ${tildePath(login.devicesFile, home)}. Check that password, or give the device an SSH key instead.`,
        }
    }
    return {
        credentials: '',
        text: junos
            ? `${refused} ${own}, with the credentials in its device file. Check ${device}'s entry there.`
            : `${refused} ${own}, with credentials from its own configuration. Check them there.`,
    }
}

export interface McpLoginHintInput {
    /** The server's name in Settings → MCP. */
    server: string
    failure: McpLoginFailure
    junos: boolean
    /** From readJunosDeviceLogin, for the Juniper server. */
    login: JunosDeviceLogin | null
    home?: string
}

/** The card shown under the answer, and the note added to the tool result for the model. */
export function buildMcpLoginHint ({ server, failure, junos, login, home = os.homedir() }: McpLoginHintInput): { hint: AgentTrailHint, modelNote: string } {
    const device = failure.device !== '' ? failure.device : login?.name ?? 'A device'
    const { text, credentials } = describeRefusal({ server, device, junos, login, home })
    const hint: AgentTrailHint = {
        kind: 'mcp-login',
        server,
        device,
        text,
        ...login?.host ? { host: login.host } : {},
        ...login?.commands ? { commands: login.commands } : {},
    }
    const modelNote = `Login refused: the "${server}" MCP server could not log in to ${device}${credentials}. `
        + 'The server logs in with its own credentials, separately from the user\'s terminal sessions, which may work fine. '
        + 'Tell the user the device refused the server\'s credentials, without guessing at other causes'
        + (hint.commands ? '. A card under your answer has the lines that add the server\'s SSH key to the device.' : '.')
        + ' A password the user types in this chat never reaches the server, and you can\'t pass one to it: if they offer one, '
        + 'say it belongs in the server\'s own settings (Settings → MCP), and don\'t call the tool again for it.'
    return { hint, modelNote }
}
