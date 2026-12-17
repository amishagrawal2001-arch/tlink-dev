import * as fs from 'fs'
import * as http from 'http'
import * as https from 'https'
import * as nodePath from 'path'
import { createHash } from 'crypto'

/**
 * Upload a model file you trained yourself to an Ollama server (on this
 * computer or another one) and make a model of it, as `ollama create` does
 * with a Modelfile:
 *   1. check that the file is a GGUF model, before sending gigabytes;
 *   2. hash it: Ollama stores files by their SHA-256;
 *   3. send it to POST /api/blobs/sha256:<hash>, unless the server has it;
 *   4. POST /api/create with the file, a context size and, if asked, the chat
 *      template and stop words of a model the server already has (a GGUF's own
 *      template often has no tool calls, and Agent mode needs them);
 *   5. read /api/show to tell whether the new model can call tools.
 *
 * Node's http, not fetch: the file is streamed (fetch can't stream a request
 * body over HTTP/1.1), and a remote Ollama needs no CORS set-up this way.
 */

export type OllamaUploadPhase = 'checking' | 'uploading' | 'creating'

export interface OllamaUploadProgress {
    phase: OllamaUploadPhase
    /** Bytes so far and in all, while checking (hashing) and uploading the file. */
    done: number
    total: number
    /** Ollama's own words while it creates the model ("parsing GGUF"…). */
    status?: string
}

export interface OllamaUploadRequest {
    /** The profile's base URL or Ollama's root URL: /v1 is removed. */
    baseUrl: string
    filePath: string
    name: string
    /** Context size the model gets (num_ctx). */
    numCtx: number
    /** An installed model whose chat template and stop words to copy. */
    templateFrom?: string
}

export interface OllamaUploadResult {
    name: string
    capabilities: string[]
    canCallTools: boolean
    /** The server had the file already, so nothing was sent. */
    alreadyOnServer: boolean
}

export interface OllamaHttpResult {
    status: number
    body: string
}

export interface OllamaRequestOptions {
    /** A JSON body. */
    json?: unknown
    /** Or a file to stream as the body. */
    filePath?: string
    fileSize?: number
    onBytes?: (bytes: number) => void
    /** Called for each line of the reply as it arrives (Ollama streams JSON lines). */
    onLine?: (line: string) => void
    signal?: AbortSignal
}

export interface OllamaUploadDeps {
    fileSize: (path: string) => number
    fileStart: (path: string, bytes: number) => Buffer
    hashFile: (path: string, onBytes: (bytes: number) => void, signal?: AbortSignal) => Promise<string>
    request: (method: string, url: string, options?: OllamaRequestOptions) => Promise<OllamaHttpResult>
}

export const OLLAMA_UPLOAD_CANCELLED = 'Upload cancelled.'

/** Context sizes offered; Agent mode needs 16k or more. */
export const OLLAMA_UPLOAD_CONTEXTS = [8192, 16384, 32768]
export const OLLAMA_UPLOAD_DEFAULT_CONTEXT = 16384

const NAME_PART = '[A-Za-z0-9][A-Za-z0-9._-]{0,79}'
const NAME_PATTERN = new RegExp(`^${NAME_PART}(:${NAME_PART})?$`)

/** `http://host:11434` from a base URL such as `http://host:11434/v1/`. */
export function ollamaRootFromBaseUrl (baseUrl: string): string {
    return baseUrl.trim()
        .replace(/\/+$/, '')
        .replace(/\/v1(\/chat\/completions)?$/, '')
        .replace(/\/+$/, '')
}

/** A model name from a file name: `My-Tune.Q4_K_M.gguf` → `my-tune.q4_k_m`. */
export function suggestOllamaModelName (fileName: string): string {
    const name = nodePath.basename(fileName)
        .replace(/\.gguf$/i, '')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[^a-z0-9]+/, '')
        .replace(/-+$/, '')
        .slice(0, 60)
    return name || 'my-model'
}

/** What's wrong with a model name, or '' when Ollama takes it. */
export function ollamaModelNameProblem (name: string): string {
    const trimmed = name.trim()
    if (!trimmed) {
        return 'Give the model a name.'
    }
    if (!NAME_PATTERN.test(trimmed)) {
        return 'Use letters, numbers, dots, dashes and underscores, starting with a letter or number. A tag can follow a colon, as in my-model:v2.'
    }
    return ''
}

/** Whether `name` is one of the installed models (`my-model` is `my-model:latest`). */
export function ollamaModelInstalled (name: string, installed: string[]): boolean {
    const full = (value: string) => {
        const trimmed = value.trim().toLowerCase()
        return trimmed.includes(':') ? trimmed : `${trimmed}:latest`
    }
    const wanted = full(name)
    return installed.some(model => full(model) === wanted)
}

/** The stop words in /api/show's `parameters` text (lines like `stop "<|im_end|>"`). */
export function parseOllamaStopWords (parameters: unknown): string[] {
    if (typeof parameters !== 'string') {
        return []
    }
    const words: string[] = []
    for (const match of parameters.matchAll(/^\s*stop\s+("(?:[^"\\]|\\.)*")\s*$/gm)) {
        try {
            words.push(JSON.parse(match[1]))
        } catch {
            // not a JSON string: skip it
        }
    }
    return words
}

/** Ollama's `{"error": "..."}` message, or the text itself. */
export function ollamaErrorText (body: string): string {
    try {
        const parsed = JSON.parse(body)
        if (parsed && typeof parsed.error === 'string') {
            return parsed.error
        }
    } catch {
        // not JSON
    }
    return body.trim().slice(0, 300)
}

/** Readable size: 1.65 GB, 512 MB, 20 KB. */
export function formatModelBytes (bytes: number): string {
    if (bytes >= 1e9) {
        return `${(bytes / 1e9).toFixed(2)} GB`
    }
    if (bytes >= 1e6) {
        return `${Math.round(bytes / 1e6)} MB`
    }
    return `${Math.max(1, Math.round(bytes / 1e3))} KB`
}

// ---- Node implementations ----

function abortError (): Error {
    return new Error(OLLAMA_UPLOAD_CANCELLED)
}

function nodeHashFile (path: string, onBytes: (bytes: number) => void, signal?: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(abortError())
            return
        }
        const hash = createHash('sha256')
        const stream = fs.createReadStream(path, { highWaterMark: 4 * 1024 * 1024 })
        const onAbort = () => stream.destroy(abortError())
        signal?.addEventListener('abort', onAbort, { once: true })
        stream.on('data', (chunk: Buffer) => {
            hash.update(chunk)
            onBytes(chunk.length)
        })
        stream.on('error', error => {
            signal?.removeEventListener('abort', onAbort)
            reject(error)
        })
        stream.on('end', () => {
            signal?.removeEventListener('abort', onAbort)
            resolve(hash.digest('hex'))
        })
    })
}

function nodeRequest (method: string, url: string, options: OllamaRequestOptions = {}): Promise<OllamaHttpResult> {
    return new Promise((resolve, reject) => {
        if (options.signal?.aborted) {
            reject(abortError())
            return
        }
        const target = new URL(url)
        const lib = target.protocol === 'https:' ? https : http
        const json = options.json === undefined ? undefined : JSON.stringify(options.json)
        const headers: Record<string, string | number> = {}
        if (json !== undefined) {
            headers['Content-Type'] = 'application/json'
            headers['Content-Length'] = Buffer.byteLength(json)
        } else if (options.filePath) {
            headers['Content-Type'] = 'application/octet-stream'
            headers['Content-Length'] = options.fileSize ?? fs.statSync(options.filePath).size
        }
        const file = json === undefined && options.filePath
            ? fs.createReadStream(options.filePath, { highWaterMark: 1024 * 1024 })
            : null
        const listeners: { abort?: () => void } = {}
        let settled = false
        const finish = (error: Error | null, result?: OllamaHttpResult) => {
            if (settled) {
                return
            }
            settled = true
            if (listeners.abort) {
                options.signal?.removeEventListener('abort', listeners.abort)
            }
            if (error) {
                file?.destroy()
                reject(error)
            } else {
                resolve(result!)
            }
        }
        const request = lib.request(target, { method, headers }, response => {
            let body = ''
            let pending = ''
            response.setEncoding('utf8')
            response.on('data', (text: string) => {
                body += text
                if (options.onLine) {
                    pending += text
                    const lines = pending.split('\n')
                    pending = lines.pop() ?? ''
                    lines.filter(line => line.trim()).forEach(line => options.onLine!(line))
                }
            })
            response.on('end', () => {
                if (options.onLine && pending.trim()) {
                    options.onLine(pending)
                }
                finish(null, { status: response.statusCode ?? 0, body })
            })
            response.on('error', error => finish(error))
        })
        listeners.abort = () => request.destroy(abortError())
        options.signal?.addEventListener('abort', listeners.abort, { once: true })
        request.on('error', error => finish(options.signal?.aborted ? abortError() : error))
        // Nothing sent or received for this long: the server is gone.
        request.setTimeout(300_000, () => request.destroy(new Error('no reply for 5 minutes')))
        if (json !== undefined) {
            request.end(json)
        } else if (file) {
            file.on('data', (chunk: Buffer) => {
                options.onBytes?.(chunk.length)
                if (!request.write(chunk)) {
                    file.pause()
                    request.once('drain', () => file.resume())
                }
            })
            file.on('end', () => request.end())
            file.on('error', error => {
                request.destroy(error)
                finish(error)
            })
        } else {
            request.end()
        }
    })
}

export const nodeOllamaUploadDeps: OllamaUploadDeps = {
    fileSize: path => fs.statSync(path).size,
    fileStart: (path, bytes) => {
        const fd = fs.openSync(path, 'r')
        try {
            const buffer = Buffer.alloc(bytes)
            const read = fs.readSync(fd, buffer, 0, bytes, 0)
            return buffer.subarray(0, read)
        } finally {
            fs.closeSync(fd)
        }
    },
    hashFile: nodeHashFile,
    request: nodeRequest,
}

function parseJsonLine (line: string): any {
    try {
        return JSON.parse(line)
    } catch {
        return null
    }
}

function readFileHead (path: string, deps: OllamaUploadDeps): { size: number, start: Buffer } {
    try {
        return { size: deps.fileSize(path), start: deps.fileStart(path, 4) }
    } catch (error) {
        throw new Error(`Can't read ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
}

function cancelled (signal?: AbortSignal): boolean {
    return !!signal?.aborted
}

function throwIfCancelled (signal?: AbortSignal): void {
    if (cancelled(signal)) {
        throw new Error(OLLAMA_UPLOAD_CANCELLED)
    }
}

function unreachable (root: string, error: unknown): Error {
    const message = error instanceof Error ? error.message : String(error)
    if (message === OLLAMA_UPLOAD_CANCELLED) {
        return new Error(OLLAMA_UPLOAD_CANCELLED)
    }
    return new Error(`Can't reach Ollama at ${root}: ${message}. Check that it runs, and that the profile's Base URL points at it.`)
}

/** `deps.request`, with a failure to connect told as "can't reach Ollama at …". */
function ask (root: string, call: OllamaRequestOptions & { method: string, url: string, deps: OllamaUploadDeps }): Promise<OllamaHttpResult> {
    const { deps, method, url, ...rest } = call
    return deps.request(method, url, rest).catch(error => {
        throw unreachable(root, error)
    })
}

async function showModel (root: string, model: string, context: { deps: OllamaUploadDeps, signal?: AbortSignal }): Promise<Record<string, any>> {
    const reply = await ask(root, { method: 'POST', url: `${root}/api/show`, json: { model }, signal: context.signal, deps: context.deps })
    if (reply.status === 404) {
        throw new Error(`Ollama has no model named ${model}.`)
    }
    if (reply.status < 200 || reply.status >= 300) {
        throw new Error(`Ollama couldn't describe ${model}: ${ollamaErrorText(reply.body) || `HTTP ${reply.status}`}`)
    }
    try {
        return JSON.parse(reply.body) ?? {}
    } catch {
        return {}
    }
}

/**
 * Upload the file and make a model of it. Progress comes through `onProgress`;
 * failures throw an Error whose message is meant for the user. Cancelling
 * through `signal` throws OLLAMA_UPLOAD_CANCELLED.
 */
export async function uploadOllamaModel (
    upload: OllamaUploadRequest,
    onProgress: (progress: OllamaUploadProgress) => void,
    options: { signal?: AbortSignal, deps?: OllamaUploadDeps } = {},
): Promise<OllamaUploadResult> {
    const { signal } = options
    const deps = options.deps ?? nodeOllamaUploadDeps
    const root = ollamaRootFromBaseUrl(upload.baseUrl)
    const name = upload.name.trim()
    const nameProblem = ollamaModelNameProblem(name)
    if (nameProblem) {
        throw new Error(nameProblem)
    }

    const { size, start } = readFileHead(upload.filePath, deps)
    if (start.toString('latin1') !== 'GGUF') {
        throw new Error('This isn\'t a GGUF model file. Convert your model to GGUF first (llama.cpp\'s convert_hf_to_gguf.py does it): the user guide\'s "Use your own model" section shows how.')
    }

    // Before the long part: the model to copy the template from must exist.
    let template = ''
    let stop: string[] = []
    if (upload.templateFrom?.trim()) {
        const source = await showModel(root, upload.templateFrom.trim(), { deps, signal })
        template = typeof source.template === 'string' ? source.template : ''
        stop = parseOllamaStopWords(source.parameters)
        if (!template) {
            throw new Error(`${upload.templateFrom} has no chat template to copy.`)
        }
    }

    onProgress({ phase: 'checking', done: 0, total: size })
    let checked = 0
    const hash = await deps.hashFile(upload.filePath, bytes => {
        checked += bytes
        onProgress({ phase: 'checking', done: checked, total: size })
    }, signal)
    throwIfCancelled(signal)
    const digest = `sha256:${hash}`
    const blobUrl = `${root}/api/blobs/${digest}`

    const alreadyOnServer = (await ask(root, { method: 'HEAD', url: blobUrl, signal, deps })).status === 200
    if (alreadyOnServer) {
        onProgress({ phase: 'uploading', done: size, total: size })
    } else {
        onProgress({ phase: 'uploading', done: 0, total: size })
        let sent = 0
        const reply = await ask(root, {
            method: 'POST',
            url: blobUrl,
            filePath: upload.filePath,
            fileSize: size,
            onBytes: bytes => {
                sent += bytes
                onProgress({ phase: 'uploading', done: sent, total: size })
            },
            signal,
            deps,
        })
        if (reply.status !== 200 && reply.status !== 201) {
            throw new Error(`Ollama didn't take the file: ${ollamaErrorText(reply.body) || `HTTP ${reply.status}`}`)
        }
    }

    onProgress({ phase: 'creating', done: size, total: size })
    const parameters: Record<string, unknown> = { num_ctx: upload.numCtx }
    if (stop.length) {
        parameters.stop = stop
    }
    // Set from the reply's lines, as they arrive.
    const outcome = { failure: '', succeeded: false }
    const reply = await ask(root, {
        method: 'POST',
        url: `${root}/api/create`,
        json: {
            model: name,
            files: { [nodePath.basename(upload.filePath)]: digest },
            parameters,
            ...template ? { template } : {},
            stream: true,
        },
        onLine: line => {
            const event = parseJsonLine(line)
            if (typeof event?.error === 'string') {
                outcome.failure = event.error
            } else if (event?.status === 'success') {
                outcome.succeeded = true
            } else if (typeof event?.status === 'string') {
                // "using existing layer sha256:1fab…" → "using existing layer"
                const status = event.status.replace(/\s*sha256:[0-9a-f]+/gi, '').trim()
                onProgress({ phase: 'creating', done: size, total: size, status })
            }
        },
        signal,
        deps,
    })
    if (reply.status < 200 || reply.status >= 300) {
        throw new Error(`Ollama couldn't create ${name}: ${ollamaErrorText(reply.body) || `HTTP ${reply.status}`}`)
    }
    if (outcome.failure) {
        throw new Error(`Ollama couldn't create ${name}: ${outcome.failure}`)
    }
    if (!outcome.succeeded) {
        throw new Error(`Ollama stopped before it finished creating ${name}.`)
    }

    const created = await showModel(root, name, { deps, signal })
    const capabilities = Array.isArray(created.capabilities) ? created.capabilities.filter((c: unknown) => typeof c === 'string') : []
    return { name, capabilities, canCallTools: capabilities.includes('tools'), alreadyOnServer }
}
