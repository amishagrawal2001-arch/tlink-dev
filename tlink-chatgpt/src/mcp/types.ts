/** One MCP server the user added in AI Chat's settings (`chatgpt.mcp.servers`). */
export interface McpServerConfig {
    /** Stable id; tool names use `name`, not this. */
    id: string
    /** Short name shown in the UI and used in tool names (mcp__<name>__<tool>). */
    name: string
    enabled: boolean
    /** 'stdio': a local command AI Chat starts; 'http': a running server's URL (Streamable HTTP). */
    transport: 'stdio' | 'http'
    /** stdio: the command line, run by the user's shell (so `npx …`, `~/bin/server --flag` work). */
    command: string
    /** stdio: extra environment variables. */
    env: Record<string, string>
    /** http: the MCP endpoint, e.g. http://localhost:8000/mcp */
    url: string
    /** http: extra request headers, e.g. Authorization. */
    headers: Record<string, string>
    /** Tools the user chose "Always allow" for: run without asking. */
    autoApprove: string[]
    /**
     * The tools offered to the model; absent means all the server lists.
     * Small local models stop calling tools when offered too many, so the
     * rest can stay off (Settings → MCP: click a tool).
     */
    offeredTools?: string[]
}

/** A server removed in Settings → MCP, kept for a while so it can be restored. */
export interface RemovedMcpServer extends McpServerConfig {
    /** When it was removed (ms since 1970); 0 if unknown. */
    removedAt: number
}

/** A tool a server lists (tools/list). */
export interface McpTool {
    name: string
    title?: string
    description?: string
    inputSchema?: Record<string, any>
    annotations?: Record<string, any>
}

/** A tools/call result. */
export interface McpCallResult {
    content?: Record<string, any>[]
    structuredContent?: unknown
    isError?: boolean
}

export interface JsonRpcRequest {
    jsonrpc: '2.0'
    id: number | string
    method: string
    params?: Record<string, any>
}

export interface JsonRpcNotification {
    jsonrpc: '2.0'
    method: string
    params?: Record<string, any>
}

export interface JsonRpcResponse {
    jsonrpc: '2.0'
    id: number | string | null
    result?: any
    error?: { code: number, message: string, data?: unknown }
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse
