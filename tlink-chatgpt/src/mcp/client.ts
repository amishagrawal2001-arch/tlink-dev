import { McpTransport } from './transports'
import { JsonRpcMessage, JsonRpcResponse, McpCallResult, McpTool } from './types'

export const MCP_PROTOCOL_VERSION = '2025-06-18'
const CLIENT_INFO = { name: 'tlink-ai-chat', version: '1.0.0' }
const LIST_PAGES_MAX = 20

interface Pending {
    resolve: (value: any) => void
    reject: (error: Error) => void
    cleanup: () => void
}

export interface RequestOptions {
    timeoutMs?: number
    /** Polled while waiting; when true the request is cancelled on the server too. */
    shouldCancel?: () => boolean
}

/** An MCP client for one server: handshake, tools/list, tools/call. */
export class McpClient {
    serverName = ''
    protocolVersion = ''
    capabilities: Record<string, any> = {}
    /** Fires when the server says its tool list changed. */
    onToolsChanged?: () => void
    /** Fires once when the connection ends (server exited, closed). */
    onClose?: (reason: string) => void

    private nextId = 1
    private pending = new Map<number | string, Pending>()
    private closedReason: string | null = null

    constructor (private transport: McpTransport) { }

    get closed (): boolean {
        return this.closedReason !== null
    }

    async connect (timeoutMs = 60_000): Promise<void> {
        await this.transport.start(message => this.handle(message), reason => this.handleClose(reason))
        try {
            const result = await this.request('initialize', {
                protocolVersion: MCP_PROTOCOL_VERSION,
                capabilities: {},
                clientInfo: CLIENT_INFO,
            }, { timeoutMs })
            this.protocolVersion = String(result?.protocolVersion ?? MCP_PROTOCOL_VERSION)
            this.capabilities = result?.capabilities && typeof result.capabilities === 'object' ? result.capabilities : {}
            const info = result?.serverInfo
            this.serverName = info?.name ? `${info.name}${info.version ? ` ${info.version}` : ''}` : ''
            this.transport.setProtocolVersion?.(this.protocolVersion)
            await this.transport.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
        } catch (error) {
            await this.close()
            throw this.withDiagnostics(error)
        }
    }

    async listTools (): Promise<McpTool[]> {
        if (!this.capabilities.tools) {
            return []
        }
        const tools: McpTool[] = []
        let cursor = ''
        for (let page = 0; page < LIST_PAGES_MAX; page++) {
            const result = await this.request('tools/list', cursor ? { cursor } : {}, { timeoutMs: 30_000 })
            for (const tool of Array.isArray(result?.tools) ? result.tools : []) {
                if (tool && typeof tool.name === 'string' && tool.name) {
                    tools.push(tool)
                }
            }
            cursor = typeof result?.nextCursor === 'string' ? result.nextCursor : ''
            if (!cursor) {
                break
            }
        }
        return tools
    }

    async callTool (name: string, args: Record<string, any>, options: RequestOptions = {}): Promise<McpCallResult> {
        const result = await this.request('tools/call', { name, arguments: args }, { timeoutMs: 120_000, ...options })
        return result && typeof result === 'object' ? result : {}
    }

    async close (): Promise<void> {
        await this.transport.close()
        this.handleClose('closed')
    }

    request (method: string, params: Record<string, any>, options: RequestOptions = {}): Promise<any> {
        if (this.closedReason !== null) {
            return Promise.reject(this.withDiagnostics(new Error(`The server connection ended (${this.closedReason}).`)))
        }
        const id = this.nextId++
        return new Promise((resolve, reject) => {
            const timeoutMs = options.timeoutMs ?? 30_000
            const timer = setTimeout(() => {
                // The spec forbids cancelling initialize; just stop waiting.
                if (method === 'initialize') {
                    this.settle(id)
                } else {
                    this.cancel(id, 'Timed out')
                }
                reject(this.withDiagnostics(new Error(`No answer to ${method} within ${Math.round(timeoutMs / 1000)} s.`)))
            }, timeoutMs)
            const poll = options.shouldCancel
                ? setInterval(() => {
                    if (options.shouldCancel?.()) {
                        this.cancel(id, 'Stopped by the user')
                        reject(new Error('Stopped.'))
                    }
                }, 250)
                : undefined
            this.pending.set(id, {
                resolve,
                reject,
                cleanup: () => {
                    clearTimeout(timer)
                    if (poll) {
                        clearInterval(poll)
                    }
                },
            })
            this.transport.send({ jsonrpc: '2.0', id, method, params }).catch(error => {
                this.settle(id)
                reject(this.withDiagnostics(error))
            })
        })
    }

    private cancel (id: number, reason: string): void {
        if (this.settle(id)) {
            this.transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason } }).catch(() => null)
        }
    }

    /** Forget a pending request; true if it was still pending. */
    private settle (id: number | string): Pending | undefined {
        const pending = this.pending.get(id)
        if (pending) {
            pending.cleanup()
            this.pending.delete(id)
        }
        return pending
    }

    private handle (message: JsonRpcMessage): void {
        // Read loosely: servers send what they send.
        const { id } = message as { id?: number | string | null }
        const hasId = typeof id === 'number' || typeof id === 'string'
        if (hasId && ('result' in message || 'error' in message)) {
            const response = message
            const pending = this.settle(id)
            if (!pending) {
                return
            }
            if (response.error) {
                pending.reject(new Error(response.error.message || `Error ${response.error.code}`))
            } else {
                pending.resolve(response.result)
            }
            return
        }
        if ('method' in message) {
            if (hasId) {
                // Requests from the server: answer pings; this client offers no other capabilities.
                const reply: JsonRpcResponse = message.method === 'ping'
                    ? { jsonrpc: '2.0', id, result: {} }
                    : { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not supported: ${message.method}` } }
                this.transport.send(reply).catch(() => null)
            } else if (message.method === 'notifications/tools/list_changed') {
                this.onToolsChanged?.()
            }
        }
    }

    private handleClose (reason: string): void {
        if (this.closedReason !== null) {
            return
        }
        this.closedReason = reason
        const error = this.withDiagnostics(new Error(`The server connection ended (${reason}).`))
        for (const id of [...this.pending.keys()]) {
            this.settle(id)?.reject(error)
        }
        this.onClose?.(reason)
    }

    private withDiagnostics (error: unknown): Error {
        const base = error instanceof Error ? error : new Error(String(error))
        const output = this.transport.diagnostics().trim()
        if (output && !base.message.includes(output)) {
            base.message = `${base.message}\nServer output:\n${output.split('\n').slice(-8).join('\n')}`
        }
        return base
    }
}
