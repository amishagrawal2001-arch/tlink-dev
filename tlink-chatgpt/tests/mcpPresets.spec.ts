import * as path from 'path'

import { isMcpToolOffered, normalizeMcpServer, toggleOfferedTool } from '../src/mcp/config'
import {
    checkPresetFolder,
    describeNodeCheck,
    describePresetServer,
    explainMcpStartError,
    findMcpPreset,
    findSamePresetServer,
    MCP_PRESETS,
    McpPreset,
    mcpPresetCommand,
    mcpServerFromPreset,
    nodeMajorVersion,
    presetFolders,
    presetForServer,
    presetPathErrorNote,
    presetToolNote,
    presetTryAsking,
    resolvePresetFolder,
} from '../src/mcp/presets'
import { describeMcpTool } from '../src/mcp/tools'
import { findNodeVersion } from '../src/mcp/transports'

const files = findMcpPreset('filesystem') as McpPreset
const everything = findMcpPreset('everything') as McpPreset

describe('MCP presets', () => {
    it('lists Files in a folder and the test server, each pinned to an exact version', () => {
        expect(MCP_PRESETS.map(preset => preset.id)).toEqual(['filesystem', 'everything'])
        for (const preset of MCP_PRESETS) {
            expect(preset.version).toMatch(/^\d+\.\d+\.\d+$/)
            expect(preset.summary.length).toBeGreaterThan(20)
            expect(preset.tryAsking.length).toBeGreaterThan(0)
            // Names go into tool names (mcp__<name>__<tool>), so keep them short and safe.
            expect(preset.name).toMatch(/^[a-z][a-z0-9-]{1,20}$/)
        }
        expect(findMcpPreset('nope')).toBeUndefined()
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
        expect(describePresetServer({ transport: 'stdio', command: 'uvx mcp-server-git' })).toBe('')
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

    it('fills the folder\'s name into the examples to try', () => {
        expect(presetTryAsking(files, '/Users/me/configs')).toEqual([
            'What files are in my configs folder?',
            'Show everything inside my configs folder as a tree.',
        ])
        expect(presetTryAsking(everything)).toEqual(everything.tryAsking)
        expect(presetTryAsking(undefined)).toEqual([])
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
    })

    it('puts the folder in each tool\'s description', () => {
        const note = presetToolNote(fsServer('/Users/me/configs'), false)
        expect(note).toBe('only for files in /Users/me/configs (read only); give full paths inside it, such as /Users/me/configs/<name>')
        expect(presetToolNote(fsServer('/Users/me/configs', { allowChanges: true }), false)).not.toContain('read only')
        expect(presetToolNote(fsServer('C:\\data', {}, true), true)).toContain('such as C:\\data\\<name>')
        expect(presetToolNote(mcpServerFromPreset(everything, {}, false), false)).toBe('')
        expect(describeMcpTool('files', { name: 'list_directory', description: 'List a directory.' }, note))
            .toBe(`[MCP server "files": ${note}] List a directory.`)
        expect(describeMcpTool('files', { name: 'x', description: 'X.' })).toBe('[MCP server "files"] X.')
    })

    it('after a refused or missing path, says where the files are and not to call the folder empty', () => {
        const server = fsServer('/Users/me/configs')
        const note = presetPathErrorNote(server, 'Access denied - path outside allowed directories: /configs not in /Users/me/configs', false)
        expect(note).toContain('can only use /Users/me/configs')
        expect(note).toContain('list_directory on /Users/me/configs')
        expect(note).toMatch(/Don't tell the user the folder is empty/)
        expect(presetPathErrorNote(server, 'ENOENT: no such file or directory, open \'/Users/me/configs/x\'', false)).not.toBe('')
        expect(presetPathErrorNote(server, 'Invalid arguments: path is required', false)).toBe('')
        expect(presetPathErrorNote(mcpServerFromPreset(everything, {}, false), 'path outside allowed directories', false)).toBe('')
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
        expect(check('/srv/configs')).toEqual({ error: '', warning: '' })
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
        expect(describeNodeCheck(files, 'v25.2.1')).toEqual({ ok: true, text: 'Needs Node.js 24 or later: found v25.2.1.' })
        expect(describeNodeCheck(files, 'v22.11.0')).toEqual({ ok: false, text: 'Needs Node.js 24 or later; this computer has v22.11.0. Update it from nodejs.org, then pick this again.' })
        expect(describeNodeCheck(files, null).ok).toBe(false)
        expect(describeNodeCheck(files, null).text).toMatch(/wasn't found on this computer\. Install it from nodejs\.org/)
    })

    it('finds node on a PATH, and null without one', async () => {
        expect(await findNodeVersion(path.dirname(process.execPath))).toMatch(/^v\d+\./)
        expect(await findNodeVersion(path.join(__dirname, 'no-such-dir'))).toBeNull()
    })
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

    it('names another missing program', () => {
        expect(explainMcpStartError(ended('zsh:1: command not found: uvx'))).toBe('uvx wasn\'t found on this computer. Install it, or put its full path in the command.')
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
