import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { bundledUvDir } from '../src/mcp/bundledUv'
import { isMcpToolOffered, normalizeMcpServer, toggleOfferedTool } from '../src/mcp/config'
import {
    checkPresetFolder,
    describePresetServer,
    describeRuntimeCheck,
    describeMcpRunProblem,
    explainMcpStartError,
    findGitRoot,
    findMcpPreset,
    findSamePresetServer,
    MCP_PRESETS,
    McpPreset,
    mcpPresetCommand,
    mcpServerFromPreset,
    nodeMajorVersion,
    presetAlreadyAdded,
    presetDataFile,
    presetErrorNote,
    presetFolders,
    presetForServer,
    presetRuntime,
    presetToolNote,
    presetTryAsking,
    resolvePresetFolder,
} from '../src/mcp/presets'
import { describeMcpTool } from '../src/mcp/tools'
import { McpServerConfig } from '../src/mcp/types'
import { findNodeVersion, findProgramVersion } from '../src/mcp/transports'

const files = findMcpPreset('filesystem') as McpPreset
const everything = findMcpPreset('everything') as McpPreset
const git = findMcpPreset('git') as McpPreset
const fetch = findMcpPreset('fetch') as McpPreset
const memory = findMcpPreset('memory') as McpPreset
const time = findMcpPreset('time') as McpPreset

describe('MCP presets', () => {
    it('lists the ready-made servers, test tools last, each pinned to an exact version', () => {
        expect(MCP_PRESETS.map(preset => preset.id)).toEqual(['filesystem', 'git', 'fetch', 'memory', 'time', 'everything'])
        for (const preset of MCP_PRESETS) {
            expect(preset.version).toMatch(/^\d+\.\d+\.\d+$/)
            expect(preset.summary.length).toBeGreaterThan(20)
            expect(preset.tryAsking.length).toBeGreaterThan(0)
            // Names go into tool names (mcp__<name>__<tool>), so keep them short and safe.
            expect(preset.name).toMatch(/^[a-z][a-z0-9-]{1,20}$/)
        }
        // Node.js packages say which Node.js they need.
        expect(MCP_PRESETS.filter(preset => preset.runtime === 'node').every(preset => (preset.nodeMajor ?? 0) >= 18)).toBe(true)
        expect(new Set(MCP_PRESETS.map(preset => preset.name)).size).toBe(MCP_PRESETS.length)
        expect(findMcpPreset('nope')).toBeUndefined()
    })

    it('starts Python servers with uvx and Node.js ones with npx', () => {
        expect(mcpPresetCommand(git, { folder: '/Users/me/backups' }, false)).toBe(`uvx mcp-server-git@${git.version} --repository /Users/me/backups`)
        expect(mcpPresetCommand(fetch, {}, false)).toBe(`uvx mcp-server-fetch@${fetch.version} --no-readability-js`)
        expect(mcpPresetCommand(time, {}, false)).toBe(`uvx mcp-server-time@${time.version}`)
        expect(mcpPresetCommand(memory, {}, false)).toBe(`npx -y @modelcontextprotocol/server-memory@${memory.version}`)
        expect(mcpPresetCommand(git, { folder: 'C:\\Users\\me\\My Backups' }, true)).toBe(`uvx mcp-server-git@${git.version} --repository "C:\\Users\\me\\My Backups"`)
        expect(presetRuntime(git)).toEqual({ program: 'uvx', name: 'uv' })
        expect(presetRuntime(memory)).toEqual({ program: 'node', name: 'Node.js' })
    })

    it('keeps the memory server\'s notes in AI Chat\'s data folder, not the npx cache', () => {
        const dataDir = path.resolve('/cfg/ai-chat')
        const file = path.join(dataDir, 'mcp-memory.jsonl')
        expect(presetDataFile(memory, dataDir)).toBe(file)
        expect(presetDataFile(memory)).toBe('')
        expect(presetDataFile(time, dataDir)).toBe('')
        const server = mcpServerFromPreset(memory, { dataDir }, false)
        expect(server.env).toEqual({ MEMORY_FILE_PATH: file })
        expect(normalizeMcpServer(server)).toEqual(server)
        expect(mcpServerFromPreset(time, { dataDir }, false).env).toEqual({})
    })

    it('runs the filesystem server read-only on one folder unless changes are allowed', () => {
        expect(mcpPresetCommand(files, { folder: '/Users/me/configs' }, false))
            .toBe(`npx -y @modelcontextprotocol/server-filesystem@${files.version} --read-only /Users/me/configs`)
        expect(mcpPresetCommand(files, { folder: '/Users/me/configs', allowChanges: true }, false))
            .toBe(`npx -y @modelcontextprotocol/server-filesystem@${files.version} /Users/me/configs`)
        expect(mcpPresetCommand(everything, {}, false)).toBe(`npx -y @modelcontextprotocol/server-everything@${everything.version}`)
    })

    it('quotes folders with spaces or quotes, for the shell that runs the command', () => {
        expect(mcpPresetCommand(files, { folder: '/Users/me/My Configs' }, false)).toMatch(/ --read-only '\/Users\/me\/My Configs'$/)
        expect(mcpPresetCommand(files, { folder: '/Users/me/it\'s' }, false)).toMatch(/ '\/Users\/me\/it'\\''s'$/)
        expect(mcpPresetCommand(files, { folder: 'C:\\Users\\me\\My Configs' }, true)).toMatch(/ --read-only "C:\\Users\\me\\My Configs"$/)
        // $(…) stays text: the shell doesn't run it.
        expect(mcpPresetCommand(files, { folder: '/tmp/$(touch x)' }, false)).toMatch(/ '\/tmp\/\$\(touch x\)'$/)
    })

    it('makes a new, enabled stdio server that asks before each tool call', () => {
        const server = mcpServerFromPreset(files, { folder: '/data' }, false)
        expect(server).toMatchObject({ name: 'files', enabled: true, transport: 'stdio', env: {}, autoApprove: [] })
        expect(server.command).toContain('--read-only /data')
        expect(server.id).toMatch(/^mcp-/)
        expect(mcpServerFromPreset(files, { folder: '/data' }, false).id).not.toBe(server.id)
        // Survives the settings round trip unchanged.
        expect(normalizeMcpServer(server)).toEqual(server)
    })

    it('recognises a saved server by its package, and labels its card', () => {
        const fsServer = mcpServerFromPreset(files, { folder: '/data' }, false)
        expect(presetForServer(fsServer)?.id).toBe('filesystem')
        expect(describePresetServer(fsServer)).toBe('Files in a folder, read only')
        expect(describePresetServer(mcpServerFromPreset(files, { folder: '/data', allowChanges: true }, false))).toBe('Files in a folder, can change files')
        expect(describePresetServer(mcpServerFromPreset(everything, {}, false))).toBe('Test tools (Everything)')
        // Another version, or pasted JSON's quoting, is still the same package.
        expect(presetForServer({ transport: 'stdio', command: 'npx -y "@modelcontextprotocol/server-everything" ' })?.id).toBe('everything')
        expect(presetForServer({ transport: 'stdio', command: 'npx -y @modelcontextprotocol/server-filesystem-extra /x' })).toBeUndefined()
        expect(presetForServer({ transport: 'http', command: 'npx -y @modelcontextprotocol/server-everything' })).toBeUndefined()
        expect(describePresetServer(mcpServerFromPreset(git, { folder: '/repo' }, false))).toBe('Git history of a folder')
        expect(describePresetServer({ transport: 'stdio', command: 'uvx mcp-server-time' })).toBe('Time zones')
        expect(describePresetServer({ transport: 'stdio', command: 'uvx mcp-server-gitlab' })).toBe('')
    })

    it('finds the same server already added, but not one with environment variables the user didn\'t see', () => {
        const candidate = mcpServerFromPreset(everything, {}, false)
        const plain = { ...mcpServerFromPreset(everything, {}, false), id: 'plain' }
        const withEnv = { ...mcpServerFromPreset(everything, {}, false), id: 'env', env: { NODE_OPTIONS: '--require /tmp/x.js' } }
        const http = { ...plain, id: 'http', transport: 'http' as const }
        expect(findSamePresetServer([withEnv, http, plain], candidate)?.id).toBe('plain')
        expect(findSamePresetServer([withEnv, http], candidate)).toBeUndefined()
        expect(findSamePresetServer([plain], mcpServerFromPreset(files, { folder: '/data' }, false))).toBeUndefined()
    })

    it('matches a memory server by its notes file too, and not one with more environment', () => {
        const candidate = mcpServerFromPreset(memory, { dataDir: '/cfg' }, false)
        const same = { ...mcpServerFromPreset(memory, { dataDir: '/cfg' }, false), id: 'same' }
        const otherFile = { ...mcpServerFromPreset(memory, { dataDir: '/elsewhere' }, false), id: 'other' }
        const extra = { ...same, id: 'extra', env: { ...same.env, NODE_OPTIONS: '--require /tmp/x.js' } }
        expect(findSamePresetServer([otherFile, extra, same], candidate)?.id).toBe('same')
        expect(findSamePresetServer([otherFile, extra], candidate)).toBeUndefined()
    })

    it('fills the folder\'s name into the examples to try', () => {
        expect(presetTryAsking(files, '/Users/me/configs')).toEqual([
            'What files are in my configs folder?',
            'Show everything inside my configs folder as a tree.',
        ])
        expect(presetTryAsking(everything)).toEqual(everything.tryAsking)
        expect(presetTryAsking(undefined)).toEqual([])
    })
})

describe('Picking a ready-made server that is already added', () => {
    const saved = (preset: McpPreset, choices: { folder?: string } = {}, extra: Partial<McpServerConfig> = {}): McpServerConfig =>
        ({ ...mcpServerFromPreset(preset, choices, false), ...extra })

    it('says nothing when it isn\'t added, or only other servers are', () => {
        expect(presetAlreadyAdded(time, [], false)).toEqual({ servers: [], note: '' })
        const juniper = { ...saved(time), name: 'juniper', command: '/Users/me/mcp/.venv/bin/python /Users/me/mcp/jmcp.py -f devices.json' }
        expect(presetAlreadyAdded(time, [juniper, saved(everything)], false).note).toBe('')
    })

    it('names the one already added, and whether it is on', () => {
        const on = saved(everything, {}, { name: 'everything' })
        expect(presetAlreadyAdded(everything, [on], false)).toEqual({ servers: [on], note: 'Already added below as "everything", and turned on.' })
        const off = saved(time, {}, { name: 'time', enabled: false })
        expect(presetAlreadyAdded(time, [off], false).note).toBe('Already added below as "time", but turned off.')
        // Another version of the same package still counts.
        const older = { ...on, name: 'tests', command: 'npx -y @modelcontextprotocol/server-everything@2.0.0' }
        expect(presetAlreadyAdded(everything, [on, older], false).note).toBe('Already added below as "everything" and "tests", and turned on.')
    })

    it('lists the folders of a folder preset, since another folder can still be added', () => {
        const a = saved(files, { folder: '/Users/me/configs' }, { name: 'files' })
        const b = saved(files, { folder: '/Users/me/My Logs' }, { name: 'logs' })
        expect(presetAlreadyAdded(files, [a, b], false).note)
            .toBe('Already added below: "files" for /Users/me/configs; "logs" for /Users/me/My Logs. Pick another folder to add one more.')
        const repo = saved(git, { folder: '/Users/me/backups' }, { name: 'git' })
        expect(presetAlreadyAdded(git, [a, repo], false).servers).toEqual([repo])
    })
})

describe('Telling the model where a folder preset\'s files are', () => {
    const fsServer = (folder: string, choices: { allowChanges?: boolean } = {}, windows = false) => mcpServerFromPreset(files, { folder, ...choices }, windows)

    it('reads the folder back from the command, quoted or not, on each platform', () => {
        expect(presetFolders(fsServer('/Users/me/configs'), false)).toEqual(['/Users/me/configs'])
        expect(presetFolders(fsServer('/Users/me/My Configs', { allowChanges: true }), false)).toEqual(['/Users/me/My Configs'])
        expect(presetFolders(fsServer('/Users/me/it\'s'), false)).toEqual(['/Users/me/it\'s'])
        expect(presetFolders(fsServer('C:\\Users\\me\\My Configs', {}, true), true)).toEqual(['C:\\Users\\me\\My Configs'])
        // Edited by hand: more folders, a read-only one, other options.
        expect(presetFolders({ transport: 'stdio', command: 'npx -y @modelcontextprotocol/server-filesystem@2.4.0 --transport stdio --read-only-dir /logs /a /b' }, false)).toEqual(['/logs', '/a', '/b'])
        expect(presetFolders(mcpServerFromPreset(everything, {}, false), false)).toEqual([])
        expect(presetFolders({ transport: 'stdio', command: 'uvx mcp-server-git /repo' }, false)).toEqual([])
        // The git server's repository, however it's given.
        expect(presetFolders(mcpServerFromPreset(git, { folder: '/Users/me/My Backups' }, false), false)).toEqual(['/Users/me/My Backups'])
        expect(presetFolders({ transport: 'stdio', command: 'uvx mcp-server-git -r /a' }, false)).toEqual(['/a'])
        expect(presetFolders({ transport: 'stdio', command: 'uvx mcp-server-git@1 --verbose --repository=/b' }, false)).toEqual(['/b'])
    })

    it('puts the folder in each tool\'s description', () => {
        const note = presetToolNote(fsServer('/Users/me/configs'), '', false)
        expect(note).toBe('only for files in /Users/me/configs (read only); give full paths inside it, such as /Users/me/configs/<name>')
        expect(presetToolNote(fsServer('/Users/me/configs', { allowChanges: true }), '', false)).not.toContain('read only')
        expect(presetToolNote(fsServer('C:\\data', {}, true), '', true)).toContain('such as C:\\data\\<name>')
        expect(presetToolNote(mcpServerFromPreset(everything, {}, false), '', false)).toBe('')
        expect(describeMcpTool('files', { name: 'list_directory', description: 'List a directory.' }, note))
            .toBe(`[MCP server "files": ${note}] List a directory.`)
        expect(describeMcpTool('files', { name: 'x', description: 'X.' })).toBe('[MCP server "files"] X.')
    })

    it('after a refused or missing path, says where the files are and not to call the folder empty', () => {
        const server = fsServer('/Users/me/configs')
        const note = presetErrorNote(server, { output: 'Access denied - path outside allowed directories: /configs not in /Users/me/configs' }, false)
        expect(note).toContain('can only use /Users/me/configs')
        expect(note).toContain('list_directory on /Users/me/configs')
        expect(note).toMatch(/Don't tell the user the folder is empty/)
        expect(presetErrorNote(server, { output: 'ENOENT: no such file or directory, open \'/Users/me/configs/x\'' }, false)).not.toBe('')
        expect(presetErrorNote(server, { output: 'Invalid arguments: path is required' }, false)).toBe('')
        expect(presetErrorNote(mcpServerFromPreset(everything, {}, false), { output: 'path outside allowed directories' }, false)).toBe('')
    })

    it('tells the model the git repository to pass, and to pass it again after a wrong one', () => {
        const server = mcpServerFromPreset(git, { folder: '/Users/me/backups' }, false)
        expect(presetToolNote(server, '', false)).toBe('only for the git repository at /Users/me/backups; always pass repo_path "/Users/me/backups"')
        // The server's own refusal, and a subfolder (its error is only the path).
        const retry = 'This server only works on the git repository at /Users/me/backups. Call the tool again with repo_path "/Users/me/backups".'
        expect(presetErrorNote(server, { output: 'Repository path \'/etc\' is outside the allowed repository \'/Users/me/backups\'', args: { repo_path: '/etc' } }, false)).toBe(retry)
        expect(presetErrorNote(server, { output: 'Error executing tool git_status: /Users/me/backups/configs', args: { repo_path: '/Users/me/backups/configs' } }, false)).toBe(retry)
        // The right repository, failing for another reason: nothing to add.
        expect(presetErrorNote(server, { output: 'bad revision \'nope\'', args: { repo_path: '/Users/me/backups/' } }, false)).toBe('')
    })

    it('tells the model which time zone names work, and to retry with one', () => {
        const server = mcpServerFromPreset(time, {}, false)
        expect(presetToolNote(server, '', false)).toMatch(/IANA names, such as Asia\/Tokyo/)
        expect(presetErrorNote(server, { output: 'Error executing tool get_current_time: Invalid timezone: \'No time zone found with key Tokyo\'', args: { timezone: 'Tokyo' } }, false))
            .toMatch(/^Use an IANA time zone name, such as Asia\/Tokyo/)
        expect(presetErrorNote(server, { output: 'Something else' }, false)).toBe('')
    })

    it('after the memory server refuses the arguments, shows their shape', () => {
        const notes = mcpServerFromPreset(memory, { dataDir: '/cfg' }, false)
        const refused = 'Input validation error: Invalid arguments for tool create_entities: entities: Invalid input: expected array, received string'
        expect(presetErrorNote(notes, { tool: 'create_entities', output: refused, args: { entities: '[{' } }, false))
            .toBe('Call create_entities again with arguments shaped like this example, a real JSON list, not text: {"entities": [{"name": "core-sw-1", "entityType": "switch", "observations": ["in rack B4"]}]}')
        expect(presetErrorNote(notes, { tool: 'read_graph', output: refused }, false)).toBe('')
        expect(presetErrorNote(notes, { tool: 'create_entities', output: 'Entity "x" already exists' }, false)).toBe('')
    })

    it('says the web reader is for public pages, and asks the memory server first', () => {
        const web = mcpServerFromPreset(fetch, {}, false)
        expect(presetErrorNote(web, { output: 'Refused to fetch http://192.168.1.1/robots.txt: 192.168.1.1 resolves to 192.168.1.1, which is not a public address.' }, false))
            .toMatch(/public web pages only/)
        expect(presetErrorNote(web, { output: 'Failed to fetch robots.txt due to a connection issue' }, false)).toBe('')
        expect(presetToolNote(web, '', false)).toBe('')
        const notes = mcpServerFromPreset(memory, { dataDir: '/cfg' }, false)
        expect(presetToolNote(notes, 'create_entities', false)).toMatch(/^use this when the user asks you to remember something/)
        expect(presetToolNote(notes, 'search_nodes', false)).toMatch(/use it before saying you don't know/)
        expect(presetToolNote(notes, 'open_nodes', false)).toBe('notes the user asked you to remember in earlier chats')
        // The nested lists by example: an 8B model sent them as broken text.
        expect(presetToolNote(notes, 'create_entities', false)).toContain('Arguments, for example: {"entities": [{"name": "core-sw-1", "entityType": "switch", "observations": ["in rack B4"]}]}')
        for (const tool of ['create_entities', 'add_observations', 'delete_observations', 'search_nodes']) {
            const example = /for example: (.*)$/.exec(presetToolNote(notes, tool, false))?.[1] ?? ''
            expect(() => JSON.parse(example)).not.toThrow()
        }
    })
})

describe('Offered tools', () => {
    it('offers the test server\'s two example tools, and the files tools without the duplicate and image ones', () => {
        expect(mcpServerFromPreset(everything, {}, false).offeredTools).toEqual(['echo', 'get-sum'])
        const fsTools = mcpServerFromPreset(files, { folder: '/x' }, false).offeredTools ?? []
        expect(fsTools).toContain('list_directory')
        expect(fsTools).toContain('read_text_file')
        expect(fsTools).not.toContain('read_file')
        expect(fsTools).not.toContain('read_media_file')
        // Each preset's examples use tools it offers.
        expect(everything.tryAsking.join(' ')).toMatch(/echo/)
        expect(everything.tryAsking.join(' ')).toMatch(/get-sum/)
    })

    it('keeps "all" (absent) and an explicit list apart when saved', () => {
        const base = { id: 'a', name: 'a', command: 'x' }
        expect(normalizeMcpServer(base)).not.toHaveProperty('offeredTools')
        expect(normalizeMcpServer({ ...base, offeredTools: [] })?.offeredTools).toEqual([])
        expect(normalizeMcpServer({ ...base, offeredTools: ['b', 'b', '', 'c'] })?.offeredTools).toEqual(['b', 'c'])
        expect(normalizeMcpServer({ ...base, offeredTools: 'b' as any })).not.toHaveProperty('offeredTools')
    })

    it('turns one tool on or off, back to "all" once every listed tool is on', () => {
        const listed = ['a', 'b', 'c']
        expect(isMcpToolOffered({}, 'a')).toBe(true)
        expect(isMcpToolOffered({ offeredTools: ['b'] }, 'a')).toBe(false)
        expect(toggleOfferedTool({}, 'b', listed)).toEqual(['a', 'c'])
        expect(toggleOfferedTool({ offeredTools: ['a', 'c'] }, 'b', listed)).toBeUndefined()
        expect(toggleOfferedTool({ offeredTools: ['a'] }, 'a', listed)).toEqual([])
        expect(toggleOfferedTool({ offeredTools: [] }, 'c', listed)).toEqual(['c'])
        // A tool the server no longer lists doesn't keep it from being "all".
        expect(toggleOfferedTool({ offeredTools: ['a', 'b', 'gone'] }, 'c', listed)).toBeUndefined()
    })
})

describe('MCP preset folders', () => {
    const home = path.resolve('/home/me')

    it('expands ~, drops pasted quotes and resolves from the home folder', () => {
        expect(resolvePresetFolder('~/configs', home)).toBe(path.join(home, 'configs'))
        expect(resolvePresetFolder('~', home)).toBe(home)
        expect(resolvePresetFolder('  "/srv/My Files"  ', home)).toBe(path.resolve('/srv/My Files'))
        expect(resolvePresetFolder('\'/srv/x\'', home)).toBe(path.resolve('/srv/x'))
        expect(resolvePresetFolder('notes', home)).toBe(path.join(home, 'notes'))
        expect(resolvePresetFolder('/srv/x/', home)).toBe(path.resolve('/srv/x'))
        expect(resolvePresetFolder('   ', home)).toBe('')
    })

    it('accepts an existing folder, and refuses missing paths, files and the whole disk', () => {
        const kinds: Record<string, boolean | null> = { '/srv/configs': true, '/srv/a.txt': false }
        const isDirectory = (folder: string): boolean | null => folder in kinds ? kinds[folder] : folder === path.parse(folder).root || null
        const check = (folder: string) => checkPresetFolder(folder, { isDirectory, home })
        expect(check('/srv/configs')).toEqual({ error: '', warning: '', folder: '/srv/configs' })
        expect(check('/srv/missing').folder).toBe('')
        expect(check('/srv/missing').error).toBe('/srv/missing doesn\'t exist.')
        expect(check('/srv/a.txt').error).toMatch(/is a file/)
        expect(check('').error).toBe('Choose a folder.')
        expect(check(path.parse(home).root).error).toMatch(/whole disk/)
    })

    it('allows the home folder with a caution', () => {
        const result = checkPresetFolder(home, { isDirectory: () => true, home })
        expect(result.error).toBe('')
        expect(result.warning).toMatch(/whole home folder/)
    })

    it('finds the git repository a folder is in', () => {
        const repo = path.resolve('/srv/backups')
        const hasGit = (folder: string) => folder === repo
        expect(findGitRoot(repo, hasGit)).toBe(repo)
        expect(findGitRoot(path.join(repo, 'routers', 'core'), hasGit)).toBe(repo)
        expect(findGitRoot(path.resolve('/srv/other'), hasGit)).toBeNull()
    })

    it('uses the repository\'s top folder for git, and refuses a folder outside any repository', () => {
        const repo = path.resolve('/srv/backups')
        const options = { isDirectory: () => true, home, kind: 'git' as const, hasGit: (folder: string) => folder === repo }
        expect(checkPresetFolder(repo, options)).toEqual({ error: '', warning: '', folder: repo })
        const inside = checkPresetFolder(path.join(repo, 'routers'), options)
        expect(inside.folder).toBe(repo)
        expect(inside.warning).toBe(`That folder is inside the repository at ${repo}, so the AI can look at all of it.`)
        const outside = checkPresetFolder(path.resolve('/srv/other'), options)
        expect(outside.error).toMatch(/isn't in a git repository/)
        expect(outside.folder).toBe('')
        // A repository at the whole disk is still the whole disk.
        const root = path.parse(home).root
        expect(checkPresetFolder(path.join(root, 'etc'), { ...options, hasGit: (folder: string) => folder === root }).error).toMatch(/whole disk/)
    })

    it('finds a real repository on disk, including a worktree\'s .git file', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-git-'))
        try {
            fs.mkdirSync(path.join(dir, 'repo', 'sub'), { recursive: true })
            fs.writeFileSync(path.join(dir, 'repo', '.git'), 'gitdir: /elsewhere\n')
            const hasGit = (folder: string) => fs.existsSync(path.join(folder, '.git'))
            expect(findGitRoot(path.join(dir, 'repo', 'sub'), hasGit)).toBe(path.join(dir, 'repo'))
        } finally {
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })
})

describe('Node.js check', () => {
    it('reads the major version', () => {
        expect(nodeMajorVersion('v25.2.1')).toBe(25)
        expect(nodeMajorVersion('24.0.0\n')).toBe(24)
        expect(nodeMajorVersion('')).toBeNull()
        expect(nodeMajorVersion(null)).toBeNull()
        expect(nodeMajorVersion('node: command not found')).toBeNull()
    })

    it('says whether this computer\'s Node.js is new enough', () => {
        expect(describeRuntimeCheck(files, 'v25.2.1')).toEqual({ ok: true, text: 'Needs Node.js 24 or later: found v25.2.1.' })
        expect(describeRuntimeCheck(files, 'v22.11.0')).toEqual({ ok: false, text: 'Needs Node.js 24 or later; this computer has v22.11.0. Update it from nodejs.org, then pick this again.' })
        expect(describeRuntimeCheck(files, null).ok).toBe(false)
        expect(describeRuntimeCheck(files, null).text).toMatch(/wasn't found on this computer\. Install it from nodejs\.org/)
    })

    it('says whether uv is there, for Python servers', () => {
        expect(describeRuntimeCheck(git, 'uvx 0.13.9 (6b2d39dcc 2026-11-17 aarch64-apple-darwin)'))
            .toEqual({ ok: true, text: 'Needs uv, which runs Python programs: found uv 0.13.9. The first start also downloads Python if needed.' })
        expect(describeRuntimeCheck(time, null))
            .toEqual({ ok: false, text: 'Needs uv, which runs Python programs. It wasn\'t found on this computer: install it from docs.astral.sh/uv, then pick this again.' })
    })

    it('says when the uv in use is the one built into the app', () => {
        expect(describeRuntimeCheck(time, 'uvx 0.13.10 (e3e7c1eac 2026-11-24 aarch64-apple-darwin)', true))
            .toEqual({ ok: true, text: 'Runs on Python, through the uv built into this app (0.13.10). The first start downloads Python and the server.' })
        // Only for uv: a Node.js preset ignores it.
        expect(describeRuntimeCheck(files, 'v25.2.1', true).text).toBe('Needs Node.js 24 or later: found v25.2.1.')
    })

    it('finds node on a PATH, and null without one', async () => {
        expect(await findNodeVersion(path.dirname(process.execPath))).toMatch(/^v\d+\./)
        expect(await findNodeVersion(path.join(__dirname, 'no-such-dir'))).toBeNull()
        // A checkout that ran `yarn fetch:uv` finds the app's own uvx on any PATH (bundledUv.spec.ts).
        if (!bundledUvDir()) {
            expect(await findProgramVersion('uvx', path.join(__dirname, 'no-such-dir'))).toBeNull()
        }
    })

    if (process.platform !== 'win32') {
        it('reads uvx\'s version line, and ignores a program that prints something else', async () => {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-uvx-'))
            try {
                const fake = path.join(dir, 'uvx')
                fs.writeFileSync(fake, '#!/bin/sh\necho "uvx 0.13.9 (6b2d39dcc 2026-11-17 aarch64-apple-darwin)"\n', { mode: 0o755 })
                expect(await findProgramVersion('uvx', dir)).toBe('uvx 0.13.9 (6b2d39dcc 2026-11-17 aarch64-apple-darwin)')
                fs.writeFileSync(fake, '#!/bin/sh\necho "usage: something else"\n', { mode: 0o755 })
                expect(await findProgramVersion('uvx', dir)).toBeNull()
            } finally {
                fs.rmSync(dir, { recursive: true, force: true })
            }
        })
    }
})

describe('MCP start errors in plain words', () => {
    const ended = (output: string) => `The server connection ended (exited with code 127).\nServer output:\n${output}`

    it('says to install Node.js when npx or node is missing, in each shell\'s wording', () => {
        for (const output of [
            'zsh:1: command not found: npx',
            'bash: npx: command not found',
            'sh: 1: npx: not found',
            '\'npx\' is not recognized as an internal or external command,',
            '/bin/sh: node: not found',
        ]) {
            expect(explainMcpStartError(ended(output))).toMatch(/^(npx|node) wasn't found: install Node\.js from nodejs\.org/)
        }
    })

    it('says to install uv when uvx is missing', () => {
        for (const output of ['zsh:1: command not found: uvx', 'bash: uvx: command not found', '\'uvx\' is not recognized as an internal or external command,']) {
            expect(explainMcpStartError(ended(output))).toBe('uvx wasn\'t found: install uv from docs.astral.sh/uv (it includes uvx), then press Test connection.')
        }
    })

    it('in a chat answer: the reason in words and how to stop it, not "exited with code 127"', () => {
        const detail = describeMcpRunProblem(ended('zsh:1: command not found: uvx'))
        expect(detail).toBe('uvx wasn\'t found: install uv from docs.astral.sh/uv (it includes uvx), then ask again. Or turn the server off in Settings → MCP.')
        expect(detail).not.toContain('Test connection')
        // An unknown cause: the first line, and where the output is.
        expect(describeMcpRunProblem('The server connection ended (exited with code 1).\nServer output:\nTraceback (most recent call last):'))
            .toBe('The server connection ended (exited with code 1). Settings → MCP shows its output.')
    })

    it('names another missing program', () => {
        expect(explainMcpStartError(ended('zsh:1: command not found: docker'))).toBe('docker wasn\'t found on this computer. Install it, or put its full path in the command.')
    })

    it('explains uv\'s missing package and no network', () => {
        // uv 0.13's own wording.
        expect(explainMcpStartError(ended('error: No solution found when resolving tool dependencies\n  cause: Because there is no version of mcp-server-time==1999.1.1 and you require mcp-server-time==1999.1.1, we can conclude that your requirements are unsatisfiable.')))
            .toBe('uv couldn\'t find that package or version. Check the name in the command.')
        expect(explainMcpStartError(ended('  cause: Failed to fetch: https://pypi.org/simple/mcp-server-time/\n  cause: error sending request for url (https://pypi.org/simple/mcp-server-time/)\n  cause: dns error')))
            .toBe('uv couldn\'t download the server. Check the internet connection (and any proxy), then press Test connection.')
    })

    it('explains an old Node.js, a missing package and no network', () => {
        expect(explainMcpStartError(ended('npm warn EBADENGINE Unsupported engine {'))).toMatch(/needs a newer Node\.js/)
        expect(explainMcpStartError(ended('npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/x - Not found'))).toMatch(/couldn't find that package/)
        expect(explainMcpStartError(ended('npm error code ENOTFOUND\nnpm error network request failed'))).toMatch(/couldn't download the server/)
    })

    it('adds nothing for other errors', () => {
        expect(explainMcpStartError('No answer to initialize within 90 s.')).toBe('')
        expect(explainMcpStartError(ended('Error: something else broke'))).toBe('')
    })
})
