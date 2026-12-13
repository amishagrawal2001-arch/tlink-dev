import { Injectable, NgZone } from '@angular/core'
import { BehaviorSubject } from 'rxjs'
import { ConfigService, isEncryptedSecret, PlatformService } from 'tlink-core'

import { refreshCaBundleFor } from './caBundle'
import { McpClient } from './client'
import { isMcpServerSetUp, isMcpToolOffered, mcpCommandFingerprint, mcpConnectionKey, normalizeMcpServer, normalizeMcpServers, normalizeRemovedServers, withRemovedServer } from './config'
import { presetToolNote } from './presets'
import { describeMcpTool, MCP_TOOLS_MAX, mcpServerSlug, mcpToolName, toParametersSchema } from './tools'
import { HttpTransport, McpTransport, StdioTransport } from './transports'
import { McpCallResult, McpServerConfig, McpTool, RemovedMcpServer } from './types'

/**
 * Headers / environment variables for connecting, without the values still
 * encrypted (saved on another computer, or the keychain refused): sending
 * the ciphertext as a token would only fail in a more confusing way.
 */
function readableEntries (values: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(values).filter(([, value]) => !isEncryptedSecret(value)))
}

export interface McpServerStatus {
    state: 'off' | 'connecting' | 'connected' | 'error'
    tools: McpTool[]
    /** "name version" the server reported. */
    serverName?: string
    error?: string
}

/** A tool definition in the OpenAI function shape the agent loop uses. */
export interface McpToolDefinition {
    type: 'function'
    'function': { name: string, description: string, parameters: Record<string, any> }
}

interface Connection {
    /** What the connection was made from; a change means reconnect. */
    key: string
    client?: McpClient
    transport?: McpTransport
    ready?: Promise<void>
}

/** localStorage key: fingerprints of the stdio commands the user allowed on this computer. */
const APPROVED_COMMANDS_KEY = 'tlink.mcp.approvedCommands'

/** What to reconnect on: how the server runs, not its name or approvals. */
const connectionKey = mcpConnectionKey

/**
 * AI Chat's MCP servers: one connection per enabled server, opened when an
 * agent run (or Test in settings) needs it, kept while it lasts, and closed
 * when its settings change, it's turned off, or the window closes.
 */
@Injectable({ providedIn: 'root' })
export class McpService {
    readonly status$ = new BehaviorSubject<Record<string, McpServerStatus>>({})
    private connections = new Map<string, Connection>()
    /** Model-facing tool name → server and tool. */
    private toolIndex = new Map<string, { serverId: string, tool: McpTool }>()

    /** One start question at a time, when several servers connect together. */
    private askQueue: Promise<unknown> = Promise.resolve()

    constructor (
        private config: ConfigService,
        private zone: NgZone,
        private platform: PlatformService,
    ) {
        window.addEventListener('beforeunload', () => this.killAll())
    }

    getServers (): McpServerConfig[] {
        return normalizeMcpServers(this.config.store?.chatgpt?.mcp?.servers)
    }

    /**
     * Save the list and drop connections that no longer match it. A server
     * whose command, URL or transport changed loses its "Always allow"
     * tools: those approvals were for what it ran before.
     */
    saveServers (servers: McpServerConfig[]): void {
        const before = new Map(this.getServers().map(server => [server.id, connectionKey(server)]))
        const store = this.config.store.chatgpt
        store.mcp ??= {}
        store.mcp.servers = normalizeMcpServers(servers).map(server => {
            const previous = before.get(server.id)
            return previous !== undefined && previous !== connectionKey(server) && server.autoApprove.length
                ? { ...server, autoApprove: [] }
                : server
        })
        this.config.save()
        this.sync()
    }

    /*
     * Changes by server, applied to the saved list (not a settings tab's
     * copy, which another tab or window may have made stale).
     */

    /**
     * `approveCommand`: the user typed or tested this server's command in
     * Settings → MCP, so starting it needs no question (see allowedToStart).
     */
    updateServer (server: McpServerConfig, options: { approveCommand?: boolean } = {}): void {
        if (options.approveCommand && server.transport === 'stdio' && server.command) {
            this.rememberApproval(server)
        }
        this.saveServers(this.getServers().map(item => item.id === server.id ? server : item))
    }

    /**
     * `approveCommand`: the user chose these in Settings → MCP after seeing
     * their commands (a ready-made server), so they start without a question.
     * Imported JSON doesn't pass it.
     */
    addServers (servers: McpServerConfig[], options: { approveCommand?: boolean } = {}): void {
        if (options.approveCommand) {
            servers.filter(server => server.transport === 'stdio' && server.command).forEach(server => this.rememberApproval(server))
        }
        this.saveServers([...this.getServers(), ...servers])
    }

    /** Remove a server; it's kept under Recently removed (see getRemovedServers). */
    removeServer (serverId: string): void {
        const server = this.getServers().find(item => item.id === serverId)
        if (server) {
            this.setRemovedServers(withRemovedServer(this.getRemovedServers(), server))
        }
        this.saveServers(this.getServers().filter(item => item.id !== serverId))
    }

    /** Put a removed server back where it was, as it was (Settings → MCP: Undo). */
    restoreServer (server: McpServerConfig, index: number): void {
        this.setRemovedServers(this.getRemovedServers().filter(item => item.id !== server.id))
        const servers = this.getServers().filter(item => item.id !== server.id)
        servers.splice(Math.min(Math.max(index, 0), servers.length), 0, normalizeMcpServer(server) ?? server)
        this.saveServers(servers)
    }

    /** The last few removed servers, newest first, with their settings and approvals. */
    getRemovedServers (): RemovedMcpServer[] {
        return normalizeRemovedServers(this.config.store?.chatgpt?.mcp?.removedServers)
    }

    /**
     * Recently removed → Restore: back at the end of the list. When the list
     * already has a server that runs the same command (or URL), that one is
     * kept and no copy is added. Returns the server now in the list.
     */
    restoreRemovedServer (serverId: string): McpServerConfig | undefined {
        const removed = this.getRemovedServers().find(item => item.id === serverId)
        const server = normalizeMcpServer(removed)
        if (!server) {
            return undefined
        }
        const same = this.getServers().find(item => item.id === server.id || connectionKey(item) === connectionKey(server))
        if (same) {
            this.setRemovedServers(this.getRemovedServers().filter(item => item.id !== serverId))
            this.saveServers(this.getServers())
            return same
        }
        this.restoreServer(server, Number.MAX_SAFE_INTEGER)
        return this.getServers().find(item => item.id === server.id)
    }

    /** Recently removed → Forget: delete it for good, with its environment and headers. */
    forgetRemovedServer (serverId: string): void {
        this.setRemovedServers(this.getRemovedServers().filter(item => item.id !== serverId))
        this.config.save()
    }

    /** Saved with the next config.save (saveServers or forgetRemovedServer). */
    private setRemovedServers (servers: RemovedMcpServer[]): void {
        const store = this.config.store.chatgpt
        store.mcp ??= {}
        store.mcp.removedServers = servers
    }

    statusOf (serverId: string): McpServerStatus {
        return this.status$.value[serverId] ?? { state: 'off', tools: [] }
    }

    /** The servers an agent run uses: turned on, with a command or URL (see isMcpServerSetUp). */
    private usableServers (): McpServerConfig[] {
        return this.getServers().filter(server => server.enabled && isMcpServerSetUp(server))
    }

    get hasEnabledServers (): boolean {
        return this.usableServers().length > 0
    }

    /** How many servers a run connects. */
    get usableServerCount (): number {
        return this.usableServers().length
    }

    /** Every server a run uses is already connected (a run won't wait on any). */
    get allEnabledConnected (): boolean {
        return this.usableServers().every(server => this.statusOf(server.id).state === 'connected')
    }

    /** Connect every server a run uses (in parallel); returns the ones that failed. */
    async prepare (): Promise<{ server: string, error: string }[]> {
        this.sync()
        const servers = this.usableServers()
        const results = await Promise.all(servers.map(async server => {
            const status = await this.connect(server.id)
            return status.state === 'error' ? { server: server.name, error: status.error ?? 'unknown error' } : null
        }))
        return results.filter((item): item is { server: string, error: string } => !!item)
    }

    /** Connect one server (or reuse its connection) and list its tools. */
    async connect (serverId: string, force = false): Promise<McpServerStatus> {
        const server = this.getServers().find(item => item.id === serverId)
        if (!server) {
            return { state: 'off', tools: [] }
        }
        const key = connectionKey(server)
        let connection = this.connections.get(serverId)
        if (connection && (force || connection.key !== key || connection.client?.closed)) {
            await this.disconnect(serverId)
            // A call made while that closed (an agent run, a second click)
            // may have opened a fresh connection: use it, don't start another.
            connection = this.connections.get(serverId)
        }
        if (!connection) {
            connection = { key }
            this.connections.set(serverId, connection)
            connection.ready = this.open(server, connection)
        }
        try {
            await connection.ready
        } catch {
            // open() recorded the error in the status.
        }
        return this.statusOf(serverId)
    }

    async disconnect (serverId: string): Promise<void> {
        const connection = this.connections.get(serverId)
        this.connections.delete(serverId)
        this.setStatus(serverId, { state: 'off', tools: [] })
        await connection?.client?.close().catch(() => null)
    }

    /**
     * Whether this computer may start `server`'s command. A stdio server runs
     * a program with the user's permissions, and its command can arrive from
     * an import or another computer's config, so one this computer hasn't
     * allowed (or whose command or environment changed since) is asked about
     * once. Approvals are kept in localStorage, never in config.yaml, so they
     * don't travel with the config.
     */
    private async allowedToStart (server: McpServerConfig): Promise<boolean> {
        const decision = this.askQueue.then(() => this.approvedCommands().has(mcpCommandFingerprint(server)) || this.askToStart(server))
        this.askQueue = decision.catch(() => false)
        return decision
    }

    private async askToStart (server: McpServerConfig): Promise<boolean> {
        const envNames = Object.keys(server.env)
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: `Start the MCP server "${server.name}"?`,
            detail: [
                'AI Chat wants to run this command on this computer, with your permissions:',
                '',
                server.command,
                ...envNames.length ? ['', `Environment variables: ${envNames.join(', ')}`] : [],
                '',
                'It wasn\'t typed or tested in Settings → MCP on this computer (it came from an import or a synced config), or it changed since you allowed it.',
            ].join('\n'),
            buttons: ['Don\'t start', 'Start'],
            defaultId: 0,
            cancelId: 0,
        })
        if (response !== 1) {
            return false
        }
        this.rememberApproval(server)
        return true
    }

    private approvedCommands (): Set<string> {
        try {
            const saved: unknown = JSON.parse(localStorage.getItem(APPROVED_COMMANDS_KEY) ?? '[]')
            return new Set(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string') : [])
        } catch {
            return new Set()
        }
    }

    private rememberApproval (server: McpServerConfig): void {
        const approved = this.approvedCommands()
        approved.add(mcpCommandFingerprint(server))
        try {
            localStorage.setItem(APPROVED_COMMANDS_KEY, JSON.stringify([...approved]))
        } catch {
            // No storage (private window): the user is asked again next time.
        }
    }

    /** Tool definitions for the connected servers' tools (capped at MCP_TOOLS_MAX). */
    toolDefinitions (): McpToolDefinition[] {
        this.toolIndex.clear()
        const definitions: McpToolDefinition[] = []
        for (const server of this.getServers()) {
            // Undefined until the server is first connected.
            const status = this.status$.value[server.id] as McpServerStatus | undefined
            if (!server.enabled || status?.state !== 'connected') {
                continue
            }
            const slug = mcpServerSlug(server.name)
            for (const tool of status.tools) {
                if (!isMcpToolOffered(server, tool.name)) {
                    continue
                }
                if (definitions.length >= MCP_TOOLS_MAX) {
                    return definitions
                }
                const name = mcpToolName(slug, tool.name)
                if (this.toolIndex.has(name)) {
                    continue
                }
                this.toolIndex.set(name, { serverId: server.id, tool })
                definitions.push({
                    type: 'function',
                    'function': { name, description: describeMcpTool(server.name, tool, presetToolNote(server, tool.name)), parameters: toParametersSchema(tool.inputSchema) },
                })
            }
        }
        return definitions
    }

    /** Model-facing names from the last toolDefinitions(). */
    /** How many MCP tools the model is offered now (connected, turned-on servers' offered tools). */
    offeredToolCount (): number {
        return this.getServers()
            .filter(server => server.enabled && this.statusOf(server.id).state === 'connected')
            .reduce((count, server) => count + this.statusOf(server.id).tools.filter(tool => isMcpToolOffered(server, tool.name)).length, 0)
    }

    toolNames (): string[] {
        return [...this.toolIndex.keys()]
    }

    /** The server and tool behind a model-facing name (from the last toolDefinitions()). */
    resolveTool (name: string): { server: McpServerConfig, tool: McpTool } | null {
        const entry = this.toolIndex.get(name)
        const server = entry && this.getServers().find(item => item.id === entry.serverId)
        return entry && server ? { server, tool: entry.tool } : null
    }

    async callTool (serverId: string, call: { tool: string, args: Record<string, any>, shouldCancel?: () => boolean }): Promise<McpCallResult> {
        await this.connect(serverId)
        const client = this.connections.get(serverId)?.client
        if (!client || client.closed) {
            throw new Error(this.statusOf(serverId).error ?? 'The MCP server is not connected.')
        }
        return client.callTool(call.tool, call.args, { shouldCancel: call.shouldCancel })
    }

    /**
     * The last device that refused each server's own login, for Settings →
     * MCP: "Connected" only means the server started. Kept for this session.
     */
    private loginFailures = new Map<string, { device: string, at: Date }>()

    noteLoginFailure (serverId: string, device: string): void {
        this.loginFailures.set(serverId, { device, at: new Date() })
    }

    /** A later call to the same device worked: its warning goes. */
    noteLoginSuccess (serverId: string, device: string): void {
        if (device && this.loginFailures.get(serverId)?.device === device) {
            this.loginFailures.delete(serverId)
        }
    }

    lastLoginFailure (serverId: string): { device: string, at: Date } | undefined {
        return this.loginFailures.get(serverId)
    }

    /** "Always allow" from the approval prompt: this tool runs without asking from now on. */
    allowAlways (serverId: string, toolName: string): void {
        const server = this.getServers().find(item => item.id === serverId)
        if (server) {
            this.updateServer({ ...server, autoApprove: [...new Set([...server.autoApprove, toolName])] })
        }
    }

    /** Close connections whose server was removed, turned off or changed how it runs. */
    sync (): void {
        const servers = new Map(this.getServers().map(server => [server.id, server]))
        for (const [id, connection] of [...this.connections]) {
            const server = servers.get(id)
            if (!server?.enabled || connectionKey(server) !== connection.key) {
                void this.disconnect(id)
            }
        }
        const kept = Object.entries(this.status$.value).filter(([id]) => servers.has(id))
        if (kept.length !== Object.keys(this.status$.value).length) {
            this.zone.run(() => this.status$.next(Object.fromEntries(kept)))
        }
    }

    private async open (server: McpServerConfig, connection: Connection): Promise<void> {
        this.setStatus(server.id, { state: 'connecting', tools: [] })
        try {
            if (server.transport === 'stdio' && !server.command) {
                throw new Error('No command set.')
            }
            if (server.transport === 'http' && !server.url) {
                throw new Error('No URL set.')
            }
            if (server.transport === 'stdio' && !await this.allowedToStart(server)) {
                throw new Error('Not started: you didn\'t allow this command to run. Check it in Settings → MCP; Test starts it.')
            }
            const transport = server.transport === 'stdio'
                ? new StdioTransport({ command: server.command, env: refreshCaBundleFor(readableEntries(server.env)) })
                : new HttpTransport({ url: server.url, headers: readableEntries(server.headers) })
            const client = new McpClient(transport)
            connection.transport = transport
            connection.client = client
            let connected = false
            client.onClose = reason => {
                // While it's starting, connect() fails with the server's
                // output (why it exited) and the catch below shows that.
                if (connected && this.connections.get(server.id) === connection) {
                    this.connections.delete(server.id)
                    const output = transport.diagnostics().trim()
                    this.setStatus(server.id, { state: 'error', tools: [], error: `Disconnected (${reason}).${output ? `\nServer output:\n${output.split('\n').slice(-8).join('\n')}` : ''}` })
                }
            }
            client.onToolsChanged = () => {
                client.listTools()
                    .then(tools => this.setStatus(server.id, { ...this.statusOf(server.id), tools }))
                    .catch(() => null)
            }
            // A first `npx -y …` downloads the package, so allow time.
            await client.connect(90_000)
            const tools = await client.listTools()
            if (this.connections.get(server.id) !== connection) {
                // Turned off, removed or replaced while connecting.
                await client.close().catch(() => null)
                return
            }
            connected = true
            this.setStatus(server.id, { state: 'connected', tools, serverName: client.serverName })
        } catch (error) {
            const current = this.connections.get(server.id) === connection
            if (current) {
                this.connections.delete(server.id)
            }
            // Connected but tools/list failed: the server is still running.
            await connection.client?.close().catch(() => null)
            if (current) {
                this.setStatus(server.id, { state: 'error', tools: [], error: error instanceof Error ? error.message : String(error) })
            }
            throw error
        }
    }

    private setStatus (serverId: string, status: McpServerStatus): void {
        this.zone.run(() => this.status$.next({ ...this.status$.value, [serverId]: status }))
    }

    private killAll (): void {
        for (const connection of this.connections.values()) {
            if (connection.transport instanceof StdioTransport) {
                connection.transport.killNow()
            }
        }
        this.connections.clear()
    }
}
