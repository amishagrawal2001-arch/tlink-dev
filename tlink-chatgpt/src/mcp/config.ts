import { createHash } from 'crypto'
import { MCP_SERVER_SLUG_MAX, mcpServerSlug } from './tools'
import { McpServerConfig, RemovedMcpServer } from './types'

const SAFE_ARG = /^[A-Za-z0-9_\-./:=@%+,]+$/

/** One argument for the shell that runs a stdio server's command line. */
export function quoteShellArg (arg: string, windows = process.platform === 'win32'): string {
    if (arg && SAFE_ARG.test(arg)) {
        return arg
    }
    return windows ? `"${arg.replace(/"/g, '""')}"` : `'${arg.replace(/'/g, '\'\\\'\'')}'`
}

const newId = (): string => `mcp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

const stringRecord = (value: unknown): Record<string, string> => {
    const out: Record<string, string> = {}
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            if (key.trim() && (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')) {
                out[key.trim()] = String(item)
            }
        }
    }
    return out
}

/**
 * Server names become part of tool names, so they must differ once slugged.
 * A clash gets a counter inside the slug's 24 characters (appending it to a
 * long name would be cut off again, and the search would never end).
 */
export function dedupeNames (servers: McpServerConfig[]): McpServerConfig[] {
    const used = new Set<string>()
    return servers.map(server => {
        let { name } = server
        let slug = mcpServerSlug(name)
        for (let n = 2; used.has(slug); n++) {
            // Slugging never lengthens a name, so this slug ends in the counter.
            const suffix = `-${n}`
            name = `${server.name.trim().slice(0, MCP_SERVER_SLUG_MAX - suffix.length)}${suffix}`
            slug = mcpServerSlug(name)
        }
        used.add(slug)
        return name === server.name ? server : { ...server, name }
    })
}

/** A saved server as a complete config (fills defaults, drops junk). */
export function normalizeMcpServer (raw: Partial<McpServerConfig> | null | undefined): McpServerConfig | null {
    if (!raw || typeof raw !== 'object') {
        return null
    }
    const name = String(raw.name ?? '').trim()
    if (!name) {
        return null
    }
    return {
        id: String(raw.id ?? '').trim() || newId(),
        name,
        enabled: raw.enabled !== false,
        transport: raw.transport === 'http' ? 'http' : 'stdio',
        command: String(raw.command ?? '').trim(),
        env: stringRecord(raw.env),
        url: String(raw.url ?? '').trim(),
        headers: stringRecord(raw.headers),
        autoApprove: Array.isArray(raw.autoApprove) ? [...new Set(raw.autoApprove.map(String).filter(Boolean))] : [],
        ...Array.isArray(raw.offeredTools) ? { offeredTools: [...new Set(raw.offeredTools.map(String).filter(Boolean))] } : {},
    }
}

/** Whether the model is offered this tool of the server (see McpServerConfig.offeredTools). */
export function isMcpToolOffered (server: Pick<McpServerConfig, 'offeredTools'>, tool: string): boolean {
    return !server.offeredTools || server.offeredTools.includes(tool)
}

/**
 * The server's offered tools after turning one on or off, given all the
 * tools it lists: undefined (all) once every listed tool is on again.
 */
export function toggleOfferedTool (server: Pick<McpServerConfig, 'offeredTools'>, tool: string, listed: string[]): string[] | undefined {
    const offered = new Set(server.offeredTools ?? listed)
    if (offered.has(tool)) {
        offered.delete(tool)
    } else {
        offered.add(tool)
    }
    return listed.every(name => offered.has(name)) ? undefined : [...offered]
}

/**
 * The server has something to start or reach: a command, or a URL. One that
 * was just added (or had it cleared) doesn't, and Agent mode skips it
 * instead of failing every run on it.
 */
export function isMcpServerSetUp (server: Pick<McpServerConfig, 'transport' | 'command' | 'url'>): boolean {
    return server.transport === 'http' ? !!server.url.trim() : !!server.command.trim()
}

export function normalizeMcpServers (raw: unknown): McpServerConfig[] {
    const servers = (Array.isArray(raw) ? raw : [])
        .map(item => normalizeMcpServer(item as Partial<McpServerConfig>))
        .filter((item): item is McpServerConfig => !!item)
    return dedupeNames(servers)
}

/** What a server runs or reaches: two servers with the same key are the same server under different names. */
export function mcpConnectionKey (server: Pick<McpServerConfig, 'transport' | 'command' | 'env' | 'url' | 'headers'>): string {
    return JSON.stringify(server.transport === 'stdio'
        ? [server.transport, server.command, server.env]
        : [server.transport, server.url, server.headers])
}

/** How many removed servers Settings → MCP keeps to restore. */
export const MCP_REMOVED_MAX = 5

/** The saved "Recently removed" list: newest first, one entry per server, at most MCP_REMOVED_MAX. */
export function normalizeRemovedServers (raw: unknown): RemovedMcpServer[] {
    const seen = new Set<string>()
    return (Array.isArray(raw) ? raw : [])
        .map((item: Partial<RemovedMcpServer> | null) => {
            const server = normalizeMcpServer(item)
            const removedAt = Number(item?.removedAt)
            return server ? { ...server, removedAt: Number.isFinite(removedAt) && removedAt > 0 ? removedAt : 0 } : null
        })
        .filter((item): item is RemovedMcpServer => !!item)
        .sort((a, b) => b.removedAt - a.removedAt)
        .filter(item => {
            if (seen.has(item.id)) {
                return false
            }
            seen.add(item.id)
            return true
        })
        .slice(0, MCP_REMOVED_MAX)
}

/**
 * The "Recently removed" list after removing `server`, newest first. It
 * replaces an older entry for the same server (same id, or same command or
 * URL). A server with no command or URL yet has nothing worth restoring.
 */
export function withRemovedServer (list: RemovedMcpServer[], server: McpServerConfig, now = Date.now()): RemovedMcpServer[] {
    if (!isMcpServerSetUp(server)) {
        return list
    }
    const key = mcpConnectionKey(server)
    const older = list.filter(item => item.id !== server.id && mcpConnectionKey(item) !== key)
    return [{ ...server, removedAt: now }, ...older].slice(0, MCP_REMOVED_MAX)
}

/** "KEY=value" lines (env) or "Name: value" lines (headers) ⇄ records, for the settings text areas. */
export function parseKeyValueLines (text: string, separator: '=' | ':'): Record<string, string> {
    const out: Record<string, string> = {}
    for (const line of text.split('\n')) {
        const at = line.indexOf(separator)
        if (at > 0) {
            const key = line.slice(0, at).trim()
            if (key) {
                out[key] = line.slice(at + 1).trim()
            }
        }
    }
    return out
}

export function formatKeyValueLines (record: Record<string, string>, separator: '=' | ':'): string {
    return Object.entries(record).map(([key, value]) => separator === '=' ? `${key}=${value}` : `${key}: ${value}`).join('\n')
}

function parseJson (text: string): any {
    try {
        return JSON.parse(text)
    } catch (error) {
        throw new Error(`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
    }
}

/**
 * Servers from the `mcpServers` JSON that Claude Desktop, Cursor and others
 * use (VS Code's `servers` and a bare name → server map work too):
 * { "mcpServers": { "files": { "command": "npx", "args": [...], "env": {...} },
 *                   "remote": { "url": "https://…/mcp", "headers": {...} } } }
 */
export function importMcpServersJson (text: string, windows = process.platform === 'win32'): { servers: McpServerConfig[], warnings: string[] } {
    const parsed = parseJson(text)
    const map = parsed?.mcpServers ?? parsed?.servers ?? parsed
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
        throw new Error('Expected an object like { "mcpServers": { "name": { "command": "…" } } }.')
    }
    const servers: McpServerConfig[] = []
    const warnings: string[] = []
    for (const [name, entry] of Object.entries(map as Record<string, any>)) {
        if (!entry || typeof entry !== 'object') {
            warnings.push(`${name}: skipped (not an object).`)
            continue
        }
        if (typeof entry.command === 'string' && entry.command.trim()) {
            const args = Array.isArray(entry.args) ? entry.args.map(String) : []
            servers.push({
                id: newId(),
                name,
                enabled: entry.disabled !== true,
                transport: 'stdio',
                command: [entry.command.trim(), ...args].map(arg => quoteShellArg(arg, windows)).join(' '),
                env: stringRecord(entry.env),
                url: '',
                headers: {},
                // Pasted JSON can't pre-approve tools; that's chosen here, per call.
                autoApprove: [],
            })
        } else if (typeof entry.url === 'string' && entry.url.trim()) {
            if (entry.type === 'sse' || /\/sse\/?$/.test(entry.url.trim())) {
                warnings.push(`${name}: uses the older SSE transport, which AI Chat doesn't support; it's added, but may not connect.`)
            }
            servers.push({
                id: newId(),
                name,
                enabled: entry.disabled !== true,
                transport: 'http',
                command: '',
                env: {},
                url: entry.url.trim(),
                headers: stringRecord(entry.headers),
                // Pasted JSON can't pre-approve tools; that's chosen here, per call.
                autoApprove: [],
            })
        } else {
            warnings.push(`${name}: skipped (needs "command" or "url").`)
        }
    }
    return { servers, warnings }
}

/**
 * What a stdio server runs: its command line and environment. Approvals to
 * start a server are kept by this fingerprint, so a changed command or
 * environment (NODE_OPTIONS, PATH, …) counts as a different program.
 */
export function mcpCommandFingerprint (server: Pick<McpServerConfig, 'command' | 'env'>): string {
    const { env } = server
    const entries = Object.keys(env).sort().map(key => [key, env[key]])
    return createHash('sha256').update(JSON.stringify([server.command, entries])).digest('hex')
}
