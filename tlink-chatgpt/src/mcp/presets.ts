import * as os from 'os'
import * as path from 'path'
import { quoteShellArg } from './config'
import { splitShellWords } from './loginHints'
import { McpServerConfig } from './types'

/**
 * Ready-made MCP servers for Settings → MCP, for people who don't know what
 * MCP is: pick one, answer its question (a folder), and it's added, turned
 * on and tested. Each is an npm package started with `npx`, pinned to an
 * exact version so what runs doesn't change under the user (its start
 * approval is tied to the command line, version included). Pick versions
 * that have been out for a couple of weeks.
 */

export interface McpPresetChoices {
    /** The folder a folder preset may use, as typed or picked. */
    folder?: string
    /** A folder preset may change files too, not only read them. */
    allowChanges?: boolean
}

export interface McpPreset {
    id: string
    /** The dropdown entry. */
    title: string
    /** The server's name; tools reach the model as mcp__<name>__<tool>. */
    name: string
    /** What it does, in plain words. */
    summary: string
    /** What it can and can't do, shown once it's picked. */
    notes: string[]
    /** Requests to try in Agent mode once it's added; {folder} is the folder's name. */
    tryAsking: string[]
    packageName: string
    version: string
    /** Lowest Node.js major version the package runs on (its `engines`). */
    nodeMajor: number
    /** It asks for a folder. */
    folder?: boolean
    /** The tools offered to the model (others stay off): fewer tools keep small models calling them. */
    offeredTools?: string[]
    /** Arguments after the package, from the user's choices (folder already resolved). */
    args: (choices: McpPresetChoices) => string[]
}

export const MCP_PRESETS: McpPreset[] = [
    {
        id: 'filesystem',
        title: 'Files in a folder',
        name: 'files',
        summary: 'Lets the AI list, read and search the files in one folder you choose, such as saved configs, logs or runbooks.',
        notes: [
            'It can\'t see anything outside that folder.',
            'It only reads, unless you let it change files.',
        ],
        tryAsking: [
            'What files are in my {folder} folder?',
            'Show everything inside my {folder} folder as a tree.',
        ],
        packageName: '@modelcontextprotocol/server-filesystem',
        version: '2.4.0',
        nodeMajor: 24,
        folder: true,
        // Not read_file (deprecated, the same as read_text_file) or
        // read_media_file (images and audio, which AI Chat doesn't pass on).
        offeredTools: [
            'read_text_file', 'read_multiple_files', 'list_directory', 'list_directory_with_sizes', 'directory_tree',
            'search_files', 'get_file_info', 'list_allowed_directories',
            'write_file', 'edit_file', 'append_file', 'create_directory', 'move_file', 'copy_file',
        ],
        args: choices => [...choices.allowChanges ? [] : ['--read-only'], choices.folder ?? ''],
    },
    {
        id: 'everything',
        title: 'Test tools (Everything)',
        name: 'everything',
        summary: 'Sample tools for trying MCP out: echo a message, add two numbers and more. It doesn\'t touch your files or devices.',
        notes: [
            'Useful to check that MCP works here; you can remove it afterwards.',
            'The AI is offered only its echo and get-sum tools. The others demonstrate MCP features; click one under the server to offer it too.',
        ],
        tryAsking: [
            'Use the echo tool to say hello.',
            'Use the get-sum tool to add 2 and 3.',
        ],
        packageName: '@modelcontextprotocol/server-everything',
        version: '2.3.1',
        nodeMajor: 24,
        offeredTools: ['echo', 'get-sum'],
        args: () => [],
    },
]

export function findMcpPreset (id: string): McpPreset | undefined {
    return MCP_PRESETS.find(preset => preset.id === id)
}

/** A preset's "Try asking" examples, with {folder} as the folder's name. */
export function presetTryAsking (preset: McpPreset | undefined, folder = ''): string[] {
    const name = path.basename(folder) || folder
    return (preset?.tryAsking ?? []).map(text => text.replace(/\{folder\}/g, name))
}

/** The full command line, as the user's shell runs it. */
export function mcpPresetCommand (preset: McpPreset, choices: McpPresetChoices = {}, windows = process.platform === 'win32'): string {
    return ['npx', '-y', `${preset.packageName}@${preset.version}`, ...preset.args(choices)]
        .map(arg => quoteShellArg(arg, windows))
        .join(' ')
}

/**
 * A typed folder as an absolute path: quotes a paste may carry are dropped,
 * `~` is the home folder (the command quotes the path, so the shell won't
 * expand it), and a relative path is taken from the home folder (where
 * stdio servers start).
 */
export function resolvePresetFolder (input: string, home = os.homedir()): string {
    let folder = input.trim().replace(/^(["'])(.*)\1$/, '$2').trim()
    if (!folder) {
        return ''
    }
    if (folder === '~' || folder.startsWith('~/') || folder.startsWith('~\\')) {
        folder = path.join(home, folder.slice(1))
    }
    return path.resolve(home, folder)
}

export interface FolderCheck {
    /** Why it can't be used; empty when it can. */
    error: string
    /** A caution that doesn't stop it. */
    warning: string
}

/**
 * Whether a resolved folder suits a folder preset: it exists, it's a folder,
 * and it isn't the whole disk. Sharing the home folder is allowed, with a
 * caution. `isDirectory` returns null for a path that doesn't exist.
 */
export function checkPresetFolder (folder: string, options: { isDirectory: (folder: string) => boolean | null, home?: string }): FolderCheck {
    if (!folder) {
        return { error: 'Choose a folder.', warning: '' }
    }
    const kind = options.isDirectory(folder)
    if (kind === null) {
        return { error: `${folder} doesn't exist.`, warning: '' }
    }
    if (!kind) {
        return { error: `${folder} is a file. Choose the folder it's in.`, warning: '' }
    }
    if (path.parse(folder).root === folder) {
        return { error: 'That\'s the whole disk. Choose a folder with just the files the AI needs.', warning: '' }
    }
    const home = path.resolve(options.home ?? os.homedir())
    if (path.resolve(folder) === home) {
        return { error: '', warning: 'That\'s your whole home folder. A smaller folder with just the files the AI needs is safer.' }
    }
    return { error: '', warning: '' }
}

/** A new, enabled server for a preset. */
export function mcpServerFromPreset (preset: McpPreset, choices: McpPresetChoices = {}, windows = process.platform === 'win32'): McpServerConfig {
    return {
        id: `mcp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        name: preset.name,
        enabled: true,
        transport: 'stdio',
        command: mcpPresetCommand(preset, choices, windows),
        env: {},
        url: '',
        headers: {},
        // Each tool call asks first; "Always allow" is chosen per tool.
        autoApprove: [],
        ...preset.offeredTools ? { offeredTools: [...preset.offeredTools] } : {},
    }
}

/**
 * A saved server that is this new one already: the same command and no
 * environment. Adding the preset again turns that one on (approving its
 * start), so one with environment variables the user didn't see here
 * (NODE_OPTIONS from a synced config, say) doesn't count.
 */
export function findSamePresetServer (servers: McpServerConfig[], candidate: Pick<McpServerConfig, 'transport' | 'command'>): McpServerConfig | undefined {
    return servers.find(server => server.transport === candidate.transport && server.command === candidate.command && !Object.keys(server.env).length)
}

/** The preset a saved server was made from, recognised by its package. */
export function presetForServer (server: Pick<McpServerConfig, 'transport' | 'command'>): McpPreset | undefined {
    if (server.transport !== 'stdio') {
        return undefined
    }
    const words = server.command.split(/\s+/).map(word => word.replace(/^["']|["']$/g, ''))
    return MCP_PRESETS.find(preset => words.some(word => word === preset.packageName || word.startsWith(`${preset.packageName}@`)))
}

/** A command's words, unquoted: cmd.exe's "…" (with "" for a quote) on Windows, the POSIX shell's rules elsewhere. */
function commandWords (command: string, windows: boolean): string[] {
    if (!windows) {
        return splitShellWords(command)
    }
    return [...command.matchAll(/"((?:[^"]|"")*)"|\S+/g)].map(match => match[0].startsWith('"') ? match[1].replace(/""/g, '"') : match[0])
}

/** The folders a folder preset's server was started with, read from its command. */
export function presetFolders (server: Pick<McpServerConfig, 'transport' | 'command'>, windows = process.platform === 'win32'): string[] {
    const preset = presetForServer(server)
    if (!preset?.folder) {
        return []
    }
    const words = commandWords(server.command, windows)
    const start = words.findIndex(word => word === preset.packageName || word.startsWith(`${preset.packageName}@`))
    const folders: string[] = []
    let options = true
    for (let i = start + 1; i < words.length; i++) {
        const word = words[i]
        if (/^(&&|\|\||;|\||&)$/.test(word)) {
            break
        }
        if (options && word === '--') {
            options = false
        } else if (options && word === '--read-only-dir' && i + 1 < words.length) {
            folders.push(words[++i])
        } else if (options && word === '--transport') {
            i++
        } else if (!options || !word.startsWith('--')) {
            folders.push(word)
        }
    }
    return folders
}

/**
 * What the model needs to know to use a folder preset's tools: the folder.
 * Without it, small models guess paths ("/configs") and read the refusal as
 * "the folder is empty". '' for other servers.
 */
export function presetToolNote (server: Pick<McpServerConfig, 'transport' | 'command'>, windows = process.platform === 'win32'): string {
    const folders = presetFolders(server, windows)
    if (!folders.length) {
        return ''
    }
    const readOnly = commandWords(server.command, windows).includes('--read-only')
    const example = `${folders[0].replace(/[\\/]+$/, '')}${windows ? '\\' : '/'}<name>`
    return `only for files in ${folders.join(' and ')}${readOnly ? ' (read only)' : ''}; give full paths inside it, such as ${example}`
}

/**
 * For a folder preset's failed call about a path: where its files are, so
 * the model tries again there instead of telling the user the folder is
 * empty or unreachable. '' when that doesn't apply.
 */
export function presetPathErrorNote (server: Pick<McpServerConfig, 'transport' | 'command'>, output: string, windows = process.platform === 'win32'): string {
    const folders = presetFolders(server, windows)
    if (!folders.length || !/outside allowed directories|ENOENT|no such file or directory/i.test(output)) {
        return ''
    }
    return `This server can only use ${folders.join(' and ')}. Call the tool again with a full path inside it (list_directory on ${folders[0]} shows what's there). Don't tell the user the folder is empty or unreachable because of this error.`
}

/** A saved server's ready-made origin, for its card ("Files in a folder, read only"); '' for others. */
export function describePresetServer (server: Pick<McpServerConfig, 'transport' | 'command'>): string {
    const preset = presetForServer(server)
    if (!preset) {
        return ''
    }
    if (!preset.folder) {
        return preset.title
    }
    return `${preset.title}, ${/(^|\s)--read-only(\s|$)/.test(server.command) ? 'read only' : 'can change files'}`
}

/** The major version in `node --version` output ("v25.2.1" → 25). */
export function nodeMajorVersion (version: string | null | undefined): number | null {
    const match = /^v?(\d+)\./.exec(String(version ?? '').trim())
    return match ? Number(match[1]) : null
}

/** What the Node.js check found, for the preset's panel. */
export function describeNodeCheck (preset: McpPreset, version: string | null): { ok: boolean, text: string } {
    const needs = `Node.js ${preset.nodeMajor} or later`
    const major = nodeMajorVersion(version)
    if (major === null) {
        return { ok: false, text: `Needs ${needs}, which wasn't found on this computer. Install it from nodejs.org, then pick this again.` }
    }
    if (major < preset.nodeMajor) {
        return { ok: false, text: `Needs ${needs}; this computer has ${version}. Update it from nodejs.org, then pick this again.` }
    }
    return { ok: true, text: `Needs ${needs}: found ${version}.` }
}

/** How each shell says a program isn't there: zsh, bash, sh/dash, cmd.exe. Tried in order. */
const MISSING_PROGRAM = [
    /command not found:\s*(\S+)/,
    /(\S+): command not found/,
    /(\S+): not found/,
    /'([^']+)' is not recognized as an internal or external command/,
]

/** The program a shell couldn't find, by its name ('' when none). */
function missingProgram (error: string): string {
    for (const pattern of MISSING_PROGRAM) {
        const match = pattern.exec(error)
        if (match?.[1]) {
            return match[1].replace(/^.*[\\/]/, '')
        }
    }
    return ''
}

/**
 * A plain-words reason for a stdio server that didn't start, from its error
 * (which ends with the server's last stderr lines), or '' when there's
 * nothing to add.
 */
export function explainMcpStartError (error: string): string {
    const program = missingProgram(error)
    if (program === 'npx' || program === 'node' || program === 'npm') {
        return `${program} wasn't found: install Node.js from nodejs.org (it includes npx), then press Test connection.`
    }
    if (program) {
        return `${program} wasn't found on this computer. Install it, or put its full path in the command.`
    }
    if (/EBADENGINE|Unsupported engine|requires Node(?:\.js)? (?:version )?>?=?\s*\d+/i.test(error)) {
        return 'This server needs a newer Node.js: update it from nodejs.org, then press Test connection.'
    }
    if (/E404|404 Not Found/.test(error) && /npm/i.test(error)) {
        return 'npm couldn\'t find that package or version. Check the name in the command.'
    }
    if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|network/i.test(error) && /npm/i.test(error)) {
        return 'npm couldn\'t download the server. Check the internet connection (and any proxy), then press Test connection.'
    }
    return ''
}
