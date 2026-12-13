import * as os from 'os'
import * as path from 'path'
import { MCP_CA_BUNDLE_FILE } from './caBundle'
import { quoteShellArg } from './config'
import { splitShellWords } from './loginHints'
import { McpServerConfig } from './types'

/**
 * Ready-made MCP servers for Settings → MCP, for people who don't know what
 * MCP is: pick one, answer its question (a folder), and it's added, turned
 * on and tested. Each is a package started with `npx` (Node.js) or `uvx`
 * (uv, for Python), pinned to an exact version so what runs doesn't change
 * under the user (its start approval is tied to the command line, version
 * included). Pick versions that have been out for a couple of weeks.
 */

/** What runs a preset's package: Node.js's `npx`, or uv's `uvx` (Python; uv fetches a Python itself when needed). */
export type McpPresetRuntime = 'node' | 'uv'

export interface McpPresetChoices {
    /** The folder a folder preset may use, as typed or picked. */
    folder?: string
    /** A folder preset may change files too, not only read them. */
    allowChanges?: boolean
    /** AI Chat's own data folder, where a preset with a data file keeps it. */
    dataDir?: string
    /** This computer can list its trusted certificates (see systemCertificates). */
    systemCertificates?: boolean
}

/** A failed call to a preset server's tool. */
export interface PresetCall {
    tool: string
    args: Record<string, unknown>
    /** What the server said. */
    output: string
}

/** A saved preset server, as its command says it was started. */
export interface PresetServerInfo {
    /** The command's words after the package, unquoted. */
    args: string[]
    /** The folders it was started with (folder presets). */
    folders: string[]
    windows: boolean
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
    runtime: McpPresetRuntime
    /** Lowest Node.js major version the package runs on (its `engines`); Node.js presets only. */
    nodeMajor?: number
    /** It asks for a folder: any folder, or one in a git repository (the repository's top folder is used). */
    folder?: 'any' | 'git'
    /** The folder field's label and example. */
    folderLabel?: string
    folderPlaceholder?: string
    /** A checkbox that lets it change things, with this label (see McpPresetChoices.allowChanges). */
    allowChangesLabel?: string
    /** A file it keeps its data in, inside AI Chat's data folder: passed in this environment variable. */
    dataFile?: { env: string, fileName: string, label: string }
    /**
     * It makes HTTPS requests from Python, so it gets a bundle of the
     * certificates this computer trusts (SSL_CERT_FILE, see caBundle.ts):
     * otherwise it fails on networks that inspect HTTPS.
     */
    systemCertificates?: boolean
    /** The tools offered to the model (others stay off): fewer tools keep small models calling them. */
    offeredTools?: string[]
    /** Arguments after the package, from the user's choices (folder already resolved). */
    args: (choices: McpPresetChoices) => string[]
    /** The folders a saved server uses, from its arguments. */
    readFolders?: (args: string[]) => string[]
    /** Added to its tools' descriptions: what the model must know to pick and call them right. */
    toolNote?: (info: PresetServerInfo, tool: string) => string
    /** Added to a failed call's result, so the model retries well instead of giving up. */
    errorNote?: (info: PresetServerInfo, call: PresetCall) => string
    /** Its card's label ("Files in a folder, read only"); the title when absent. */
    cardLabel?: (info: PresetServerInfo) => string
}

/** The filesystem server's folders: its arguments, minus options (`--read-only-dir X` is a folder too). */
function filesystemFolders (args: string[]): string[] {
    const folders: string[] = []
    let options = true
    for (let i = 0; i < args.length; i++) {
        const word = args[i]
        if (options && word === '--') {
            options = false
        } else if (options && word === '--read-only-dir' && i + 1 < args.length) {
            folders.push(args[++i])
        } else if (options && word === '--transport') {
            i++
        } else if (!options || !word.startsWith('--')) {
            folders.push(word)
        }
    }
    return folders
}

/** The git server's repository: `--repository X`, `-r X` or `--repository=X`. */
function gitRepositories (args: string[]): string[] {
    for (let i = 0; i < args.length; i++) {
        const word = args[i]
        if ((word === '--repository' || word === '-r') && i + 1 < args.length) {
            return [args[i + 1]]
        }
        if (word.startsWith('--repository=')) {
            return [word.slice('--repository='.length)]
        }
    }
    return []
}

/**
 * The memory server's tools say "entities", "observations" and "knowledge
 * graph"; asked to "remember that lab-1 is at 10.0.0.1", an 8B model opened
 * an SSH connection instead. Each says what it's for in plain words.
 */
const MEMORY_TOOL_NOTES: Record<string, string> = {
    create_entities: 'use this when the user asks you to remember something: save each thing (a device, a site, a person) as an entity, with the facts as its observations',
    add_observations: 'adds facts the user asks you to remember to something already saved',
    delete_observations: 'forgets saved facts when the user asks',
    search_nodes: 'looks up what the user asked you to remember in earlier chats; use it before saying you don\'t know',
    read_graph: 'everything the user asked you to remember in earlier chats; call it with no arguments',
}

/** The memory tools' arguments by example: their nested lists trip small models up. */
const MEMORY_TOOL_EXAMPLES: Record<string, string> = {
    create_entities: '{"entities": [{"name": "core-sw-1", "entityType": "switch", "observations": ["in rack B4"]}]}',
    add_observations: '{"observations": [{"entityName": "core-sw-1", "contents": ["runs firmware 22.4"]}]}',
    delete_observations: '{"deletions": [{"entityName": "core-sw-1", "observations": ["in rack B4"]}]}',
    search_nodes: '{"query": "core-sw-1"}',
}

function memoryToolNote (_info: PresetServerInfo, tool: string): string {
    const note = MEMORY_TOOL_NOTES[tool] ?? 'notes the user asked you to remember in earlier chats'
    const example = MEMORY_TOOL_EXAMPLES[tool]
    return example ? `${note}. Arguments, for example: ${example}` : note
}

/** The memory server refused a call's arguments: the right shape, by example. */
function memoryErrorNote (_info: PresetServerInfo, { tool, output }: PresetCall): string {
    const example = MEMORY_TOOL_EXAMPLES[tool]
    return example && /Input validation error|Invalid arguments|expected (array|object|string)/i.test(output)
        ? `Call ${tool} again with arguments shaped like this example, a real JSON list, not text: ${example}`
        : ''
}

const trimSlashes = (folder: string): string => folder.replace(/(.)[\\/]+$/, '$1')

/**
 * The filesystem server's folders, for its tools' descriptions. Without
 * them, small models guess paths ("/configs") and read the refusal as "the
 * folder is empty".
 */
function filesystemToolNote ({ args, folders, windows }: PresetServerInfo): string {
    const example = `${trimSlashes(folders[0])}${windows ? '\\' : '/'}<name>`
    return `only for files in ${folders.join(' and ')}${args.includes('--read-only') ? ' (read only)' : ''}; give full paths inside it, such as ${example}`
}

/** A git call for another path, or one the server refused: the repository to pass instead. */
function gitErrorNote ({ folders }: PresetServerInfo, { output, args }: PresetCall): string {
    const given = typeof args.repo_path === 'string' ? trimSlashes(args.repo_path.trim()) : ''
    const wrongPath = !!given && given !== trimSlashes(folders[0])
    return wrongPath || /outside the allowed repository|not a git repository|InvalidGitRepository|NoSuchPath/i.test(output)
        ? `This server only works on the git repository at ${folders[0]}. Call the tool again with repo_path "${folders[0]}".`
        : ''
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
        runtime: 'node',
        nodeMajor: 24,
        folder: 'any',
        folderLabel: 'Folder',
        folderPlaceholder: '~/Documents/configs',
        allowChangesLabel: 'Let the AI change files in this folder (create, edit, move). Off: it can only read them.',
        // Not read_file (deprecated, the same as read_text_file) or
        // read_media_file (images and audio, which AI Chat doesn't pass on).
        offeredTools: [
            'read_text_file', 'read_multiple_files', 'list_directory', 'list_directory_with_sizes', 'directory_tree',
            'search_files', 'get_file_info', 'list_allowed_directories',
            'write_file', 'edit_file', 'append_file', 'create_directory', 'move_file', 'copy_file',
        ],
        args: choices => [...choices.allowChanges ? [] : ['--read-only'], choices.folder ?? ''],
        readFolders: filesystemFolders,
        toolNote: filesystemToolNote,
        errorNote: ({ folders }, { output }) => /outside allowed directories|ENOENT|no such file or directory/i.test(output)
            ? `This server can only use ${folders.join(' and ')}. Call the tool again with a full path inside it (list_directory on ${folders[0]} shows what's there). Don't tell the user the folder is empty or unreachable because of this error.`
            : '',
        cardLabel: ({ args }) => `Files in a folder, ${args.includes('--read-only') ? 'read only' : 'can change files'}`,
    },
    {
        id: 'git',
        title: 'Git history of a folder',
        name: 'git',
        summary: 'Lets the AI look through a git repository you choose: what changed, the commit history and what each commit did. Handy for config backups kept in git.',
        notes: [
            'It only looks: the tools that commit, stage, reset or switch branches aren\'t offered to the AI. Click one under the server to offer it.',
            'It can\'t see other repositories or files outside this one.',
        ],
        tryAsking: [
            'What changed in my {folder} repository since the last commit?',
            'Show the last 5 commits in my {folder} repository.',
        ],
        packageName: 'mcp-server-git',
        version: '2026.11.18',
        runtime: 'uv',
        folder: 'git',
        folderLabel: 'Repository folder',
        folderPlaceholder: '~/config-backups',
        // Read-only tools only. Not git_diff_staged, git_branch or git_remote:
        // rarely needed, and fewer tools keep small models calling them.
        offeredTools: ['git_status', 'git_log', 'git_show', 'git_diff_unstaged', 'git_diff'],
        args: choices => ['--repository', choices.folder ?? ''],
        readFolders: gitRepositories,
        // Every tool takes repo_path, and only the repository's top folder works.
        toolNote: ({ folders }) => `only for the git repository at ${folders[0]}; always pass repo_path "${folders[0]}"`,
        errorNote: gitErrorNote,
    },
    {
        id: 'fetch',
        title: 'Read web pages',
        name: 'web',
        summary: 'Lets the AI read a web page you point it to, such as release notes, a vendor\'s documentation or an RFC, as plain text.',
        notes: [
            'It reads public pages only: not addresses on your own network (such as 192.168.x.x), and it can\'t sign in to sites or fill in forms.',
            'A page can contain text aimed at the AI. It still asks you before every tool use, so check what it wants to do next.',
            'It follows each site\'s robots.txt rules, so some sites refuse.',
            'It trusts the same certificates as this computer, so it also works on work networks that inspect HTTPS.',
        ],
        tryAsking: [
            'Read https://www.rfc-editor.org/rfc/rfc8040.txt and tell me in two sentences what RESTCONF is.',
            'Read https://example.com and tell me what it says.',
        ],
        packageName: 'mcp-server-fetch',
        version: '2026.11.18',
        runtime: 'uv',
        // Its pure-Python page reader: the default one starts Node.js and
        // installs Readability.js from npm at run time, an unpinned download.
        args: () => ['--no-readability-js'],
        systemCertificates: true,
        errorNote: (_info, { output }) => /not a public address/i.test(output)
            ? 'This server is set up to read public web pages only, not addresses on the user\'s own network. Tell the user that instead of suggesting options.'
            : '',
    },
    {
        id: 'memory',
        title: 'Notes the AI remembers',
        name: 'memory',
        summary: 'Gives the AI a notebook that lasts between chats: it can save facts you tell it, such as "lab-1 is at 10.0.0.1", and look them up later.',
        notes: [
            'The notes stay in a file on this computer (shown below).',
            'It asks you before each save or lookup, like any tool.',
        ],
        tryAsking: [
            'Remember that router lab-1 is at 10.0.0.1.',
            'What do you remember about lab-1?',
        ],
        packageName: '@modelcontextprotocol/server-memory',
        version: '2.2.1',
        runtime: 'node',
        nodeMajor: 24,
        // Its default file is inside the npx cache, which npm can delete.
        dataFile: { env: 'MEMORY_FILE_PATH', fileName: 'mcp-memory.jsonl', label: 'Notes are saved in' },
        // Save, add to, forget and look up. Not the relation tools or whole-entity deletes.
        offeredTools: ['create_entities', 'add_observations', 'delete_observations', 'search_nodes', 'read_graph'],
        args: () => [],
        toolNote: memoryToolNote,
        errorNote: memoryErrorNote,
    },
    {
        id: 'time',
        title: 'Time zones',
        name: 'time',
        summary: 'Tells the AI the current time anywhere and converts times between zones, for example to plan a maintenance window across sites.',
        notes: [
            'It only reads the clock; it doesn\'t change anything.',
        ],
        tryAsking: [
            'What time is it in Tokyo right now?',
            'If a maintenance window starts at 22:00 in New York, what time is that in London?',
        ],
        packageName: 'mcp-server-time',
        version: '2026.11.18',
        runtime: 'uv',
        // Not get_time_ago: rarely needed.
        offeredTools: ['get_current_time', 'convert_time'],
        args: () => [],
        // It takes IANA names only; small models pass "Tokyo".
        toolNote: () => 'time zones are IANA names, such as Asia/Tokyo, Europe/London or America/New_York',
        errorNote: (_info, { output }) => /invalid timezone|no time zone found/i.test(output)
            ? 'Use an IANA time zone name, such as Asia/Tokyo for Tokyo or America/New_York for New York, and call the tool again.'
            : '',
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
        runtime: 'node',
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
    const launcher = preset.runtime === 'uv' ? ['uvx'] : ['npx', '-y']
    return [...launcher, `${preset.packageName}@${preset.version}`, ...preset.args(choices)]
        .map(arg => quoteShellArg(arg, windows))
        .join(' ')
}

/** Where a preset with a data file keeps it ('' for others, or without a data folder). */
export function presetDataFile (preset: McpPreset, dataDir = ''): string {
    return preset.dataFile && dataDir ? path.join(dataDir, preset.dataFile.fileName) : ''
}

/** A new preset server's environment: its data file, and the certificate bundle for one that fetches pages. */
export function presetEnv (preset: McpPreset, choices: McpPresetChoices = {}): Record<string, string> {
    const env: Record<string, string> = {}
    const dataFile = presetDataFile(preset, choices.dataDir)
    if (preset.dataFile && dataFile) {
        env[preset.dataFile.env] = dataFile
    }
    if (preset.systemCertificates && choices.systemCertificates && choices.dataDir) {
        env.SSL_CERT_FILE = path.join(choices.dataDir, MCP_CA_BUNDLE_FILE)
    }
    return env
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

/** The top folder of the git repository a folder is in (the one holding `.git`), or null. */
export function findGitRoot (folder: string, hasGit: (folder: string) => boolean): string | null {
    let current = path.resolve(folder)
    for (;;) {
        if (hasGit(current)) {
            return current
        }
        const parent = path.dirname(current)
        if (parent === current) {
            return null
        }
        current = parent
    }
}

export interface FolderCheck {
    /** Why it can't be used; empty when it can. */
    error: string
    /** A caution that doesn't stop it. */
    warning: string
    /** The folder the server gets: the one checked, or its repository's top folder ('' on error). */
    folder: string
}

export interface FolderCheckOptions {
    /** null for a path that doesn't exist. */
    isDirectory: (folder: string) => boolean | null
    home?: string
    /** 'git': it must be in a git repository; `hasGit` says whether a folder holds `.git`. */
    kind?: 'any' | 'git'
    hasGit?: (folder: string) => boolean
}

/**
 * Whether a resolved folder suits a folder preset: it exists, it's a folder,
 * and it isn't the whole disk; for git, it's in a repository, whose top
 * folder is used. Sharing the home folder is allowed, with a caution.
 */
export function checkPresetFolder (folder: string, options: FolderCheckOptions): FolderCheck {
    const refuse = (error: string): FolderCheck => ({ error, warning: '', folder: '' })
    if (!folder) {
        return refuse('Choose a folder.')
    }
    const kind = options.isDirectory(folder)
    if (kind === null) {
        return refuse(`${folder} doesn't exist.`)
    }
    if (!kind) {
        return refuse(`${folder} is a file. Choose the folder it's in.`)
    }
    let use = folder
    const warnings: string[] = []
    if (options.kind === 'git') {
        const root = findGitRoot(folder, options.hasGit ?? (() => false))
        if (!root) {
            return refuse(`${folder} isn't in a git repository. Choose a repository's folder (the one with the .git folder in it).`)
        }
        if (root !== path.resolve(folder)) {
            warnings.push(`That folder is inside the repository at ${root}, so the AI can look at all of it.`)
        }
        use = root
    }
    if (path.parse(use).root === use) {
        return refuse('That\'s the whole disk. Choose a folder with just the files the AI needs.')
    }
    const home = path.resolve(options.home ?? os.homedir())
    if (path.resolve(use) === home) {
        warnings.push('That\'s your whole home folder. A smaller folder with just the files the AI needs is safer.')
    }
    return { error: '', warning: warnings.join(' '), folder: use }
}

/** A new, enabled server for a preset. */
export function mcpServerFromPreset (preset: McpPreset, choices: McpPresetChoices = {}, windows = process.platform === 'win32'): McpServerConfig {
    return {
        id: `mcp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        name: preset.name,
        enabled: true,
        transport: 'stdio',
        command: mcpPresetCommand(preset, choices, windows),
        env: presetEnv(preset, choices),
        url: '',
        headers: {},
        // Each tool call asks first; "Always allow" is chosen per tool.
        autoApprove: [],
        ...preset.offeredTools ? { offeredTools: [...preset.offeredTools] } : {},
    }
}

function sameEnv (a: Record<string, string>, b: Record<string, string>): boolean {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key])
}

/**
 * A saved server that is this new one already: the same command and the
 * same environment. Adding the preset again turns that one on (approving
 * its start), so one with environment variables the user didn't see here
 * (NODE_OPTIONS from a synced config, say) doesn't count.
 */
export function findSamePresetServer (servers: McpServerConfig[], candidate: Pick<McpServerConfig, 'transport' | 'command' | 'env'>): McpServerConfig | undefined {
    return servers.find(server => server.transport === candidate.transport && server.command === candidate.command && sameEnv(server.env, candidate.env))
}

const isPackageWord = (preset: McpPreset, word: string): boolean => word === preset.packageName || word.startsWith(`${preset.packageName}@`)

/** The preset a saved server was made from, recognised by its package. */
export function presetForServer (server: Pick<McpServerConfig, 'transport' | 'command'>): McpPreset | undefined {
    if (server.transport !== 'stdio') {
        return undefined
    }
    const words = server.command.split(/\s+/).map(word => word.replace(/^["']|["']$/g, ''))
    return MCP_PRESETS.find(preset => words.some(word => isPackageWord(preset, word)))
}

/** A command's words, unquoted: cmd.exe's "…" (with "" for a quote) on Windows, the POSIX shell's rules elsewhere. */
function commandWords (command: string, windows: boolean): string[] {
    if (!windows) {
        return splitShellWords(command)
    }
    return [...command.matchAll(/"((?:[^"]|"")*)"|\S+/g)].map(match => match[0].startsWith('"') ? match[1].replace(/""/g, '"') : match[0])
}

/** A saved server's preset and what its command says, or null for other servers. */
function presetServerInfo (server: Pick<McpServerConfig, 'transport' | 'command'>, windows: boolean): { preset: McpPreset, info: PresetServerInfo } | null {
    const preset = presetForServer(server)
    if (!preset) {
        return null
    }
    const words = commandWords(server.command, windows)
    const start = words.findIndex(word => isPackageWord(preset, word))
    const args: string[] = []
    for (const word of start < 0 ? [] : words.slice(start + 1)) {
        if (/^(&&|\|\||;|\||&)$/.test(word)) {
            break
        }
        args.push(word)
    }
    return { preset, info: { args, folders: preset.readFolders?.(args) ?? [], windows } }
}

/** The folders a folder preset's server was started with, read from its command. */
export function presetFolders (server: Pick<McpServerConfig, 'transport' | 'command'>, windows = process.platform === 'win32'): string[] {
    return presetServerInfo(server, windows)?.info.folders ?? []
}

/**
 * Settings → MCP: the saved servers made from a ready-made one, and what to
 * say when it's picked again. One without a folder has nothing to add a
 * second time; one with a folder can be added once per folder.
 */
export function presetAlreadyAdded (preset: McpPreset, servers: McpServerConfig[], windows = process.platform === 'win32'): { servers: McpServerConfig[], note: string } {
    const existing = servers.filter(server => presetForServer(server)?.id === preset.id)
    if (!existing.length) {
        return { servers: [], note: '' }
    }
    if (preset.folder) {
        const where = existing.map(server => {
            const folders = presetFolders(server, windows)
            return folders.length ? `"${server.name}" for ${folders.join(', ')}` : `"${server.name}"`
        })
        return { servers: existing, note: `Already added below: ${where.join('; ')}. Pick another folder to add one more.` }
    }
    const names = existing.map(server => `"${server.name}"`).join(' and ')
    return {
        servers: existing,
        note: existing.some(server => server.enabled) ? `Already added below as ${names}, and turned on.` : `Already added below as ${names}, but turned off.`,
    }
}

/**
 * What the model needs to know to use a preset's tools, for their
 * descriptions: the folder, or the kind of names it takes. '' for other
 * servers, and for a folder preset whose folder can't be read back.
 */
export function presetToolNote (server: Pick<McpServerConfig, 'transport' | 'command'>, tool = '', windows = process.platform === 'win32'): string {
    const found = presetServerInfo(server, windows)
    if (!found?.preset.toolNote || found.preset.folder && !found.info.folders.length) {
        return ''
    }
    return found.preset.toolNote(found.info, tool)
}

/**
 * For a preset's failed call: how to call it right (the folder, the name
 * format), so the model tries again instead of telling the user it's
 * empty or unreachable. '' when that doesn't apply.
 */
export function presetErrorNote (
    server: Pick<McpServerConfig, 'transport' | 'command'>,
    call: { output: string, args?: Record<string, unknown>, tool?: string },
    windows = process.platform === 'win32',
): string {
    const found = presetServerInfo(server, windows)
    if (!found?.preset.errorNote || found.preset.folder && !found.info.folders.length) {
        return ''
    }
    return found.preset.errorNote(found.info, { output: call.output, args: call.args ?? {}, tool: call.tool ?? '' })
}

/** A saved server's ready-made origin, for its card ("Files in a folder, read only"); '' for others. */
export function describePresetServer (server: Pick<McpServerConfig, 'transport' | 'command'>, windows = process.platform === 'win32'): string {
    const found = presetServerInfo(server, windows)
    if (!found) {
        return ''
    }
    return found.preset.cardLabel?.(found.info) ?? found.preset.title
}

/** The major version in `node --version` output ("v25.2.1" → 25). */
export function nodeMajorVersion (version: string | null | undefined): number | null {
    const match = /^v?(\d+)\./.exec(String(version ?? '').trim())
    return match ? Number(match[1]) : null
}

/** The program that must be on the PATH to run a preset ('node' for npx, 'uvx'), and its name for people. */
export function presetRuntime (preset: Pick<McpPreset, 'runtime'>): { program: 'node' | 'uvx', name: string } {
    return preset.runtime === 'uv' ? { program: 'uvx', name: 'uv' } : { program: 'node', name: 'Node.js' }
}

/**
 * What the runtime check found, for the preset's panel: `version` is the
 * output of `node --version` or `uvx --version` on the login PATH, or null
 * when the program isn't there. `builtIn`: that uvx is the app's own (the
 * user has none).
 */
export function describeRuntimeCheck (preset: McpPreset, version: string | null, builtIn = false): { ok: boolean, text: string } {
    if (preset.runtime === 'uv') {
        const found = /(\d+\.\d+(?:\.\d+)?)/.exec(version ?? '')
        if (found && builtIn) {
            return { ok: true, text: `Runs on Python, through the uv built into this app (${found[1]}). The first start downloads Python and the server.` }
        }
        return found
            ? { ok: true, text: `Needs uv, which runs Python programs: found uv ${found[1]}. The first start also downloads Python if needed.` }
            : { ok: false, text: 'Needs uv, which runs Python programs. It wasn\'t found on this computer: install it from docs.astral.sh/uv, then pick this again.' }
    }
    const needs = `Node.js ${preset.nodeMajor ?? 0} or later`
    const major = nodeMajorVersion(version)
    if (major === null) {
        return { ok: false, text: `Needs ${needs}, which wasn't found on this computer. Install it from nodejs.org, then pick this again.` }
    }
    if (major < (preset.nodeMajor ?? 0)) {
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
 * nothing to add. `then` is the next step after a fix (Settings has a Test
 * connection button; a chat answer doesn't).
 */
export function explainMcpStartError (error: string, then = 'press Test connection'): string {
    const program = missingProgram(error)
    if (program === 'npx' || program === 'node' || program === 'npm') {
        return `${program} wasn't found: install Node.js from nodejs.org (it includes npx), then ${then}.`
    }
    if (program === 'uvx' || program === 'uv') {
        return `${program} wasn't found: install uv from docs.astral.sh/uv (it includes uvx), then ${then}.`
    }
    if (program) {
        return `${program} wasn't found on this computer. Install it, or put its full path in the command.`
    }
    if (/EBADENGINE|Unsupported engine|requires Node(?:\.js)? (?:version )?>?=?\s*\d+/i.test(error)) {
        return `This server needs a newer Node.js: update it from nodejs.org, then ${then}.`
    }
    if (/E404|404 Not Found/.test(error) && /npm/i.test(error)) {
        return 'npm couldn\'t find that package or version. Check the name in the command.'
    }
    if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|network/i.test(error) && /npm/i.test(error)) {
        return `npm couldn't download the server. Check the internet connection (and any proxy), then ${then}.`
    }
    // uv's wording (its errors start "error:" and list causes).
    if (/No solution found when resolving tool dependencies|was not found in the package registry/.test(error)) {
        return 'uv couldn\'t find that package or version. Check the name in the command.'
    }
    if (/Failed to fetch: https?:|error sending request for url|dns error|tcp connect error/i.test(error)) {
        return `uv couldn't download the server. Check the internet connection (and any proxy), then ${then}.`
    }
    return ''
}

/**
 * The detail under "MCP server "x" unavailable" in a chat answer: why, in
 * words when it's a known cause, and what to do. The server is tried again
 * with every message, so this also says how to stop that.
 */
export function describeMcpRunProblem (error: string): string {
    const explained = explainMcpStartError(error, 'ask again')
    return explained
        ? `${explained} Or turn the server off in Settings → MCP.`
        : `${error.split('\n')[0]} Settings → MCP shows its output.`
}
