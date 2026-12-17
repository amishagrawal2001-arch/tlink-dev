import {
    formatModelBytes,
    OLLAMA_UPLOAD_CANCELLED,
    ollamaErrorText,
    ollamaModelInstalled,
    ollamaModelNameProblem,
    ollamaRootFromBaseUrl,
    OllamaRequestOptions,
    OllamaUploadDeps,
    OllamaUploadProgress,
    parseOllamaStopWords,
    suggestOllamaModelName,
    uploadOllamaModel,
} from '../src/providers/ollamaUpload'

interface Call { method: string, url: string, options: OllamaRequestOptions }

/** A fake Ollama: `replies` answers by "METHOD path"; every request is recorded. */
function fakeOllama (replies: Record<string, { status: number, body?: string, lines?: string[] }>, file = { size: 3000, start: 'GGUF' }) {
    const calls: Call[] = []
    const deps: OllamaUploadDeps = {
        fileSize: () => file.size,
        fileStart: () => Buffer.from(file.start, 'latin1'),
        hashFile: async (_path, onBytes) => {
            onBytes(1000)
            onBytes(2000)
            return 'ab'.repeat(32)
        },
        request: async (method, url, options = {}) => {
            calls.push({ method, url, options })
            const key = `${method} ${new URL(url).pathname}`
            const reply = replies[key] ?? Object.entries(replies).find(([k]) => key.startsWith(k))?.[1]
            if (!reply) {
                throw new Error(`no reply for ${key}`)
            }
            if (options.filePath && options.onBytes) {
                options.onBytes(1500)
                options.onBytes(1500)
            }
            reply.lines?.forEach(line => options.onLine?.(line))
            return { status: reply.status, body: reply.body ?? (reply.lines ?? []).join('\n') }
        },
    }
    return { deps, calls }
}

const CREATED = ['{"status":"parsing GGUF"}', '{"status":"using existing layer sha256:1fabf28bda17e968"}', '{"status":"writing manifest"}', '{"status":"success"}']
const showWithTools = JSON.stringify({ capabilities: ['completion', 'tools'] })

const upload = (overrides = {}) => ({
    baseUrl: 'http://192.0.2.10:11434/v1',
    filePath: '/models/My-Tune.Q4_K_M.gguf',
    name: 'my-tune',
    numCtx: 16384,
    ...overrides,
})

describe('helpers', () => {
    test('root URL from a base URL', () => {
        expect(ollamaRootFromBaseUrl('http://localhost:11434/v1')).toBe('http://localhost:11434')
        expect(ollamaRootFromBaseUrl('http://localhost:11434/v1/')).toBe('http://localhost:11434')
        expect(ollamaRootFromBaseUrl(' http://192.0.2.10:11434 ')).toBe('http://192.0.2.10:11434')
        expect(ollamaRootFromBaseUrl('http://localhost:11434/v1/chat/completions')).toBe('http://localhost:11434')
    })

    test('a name from the file name', () => {
        expect(suggestOllamaModelName('/models/My-Tune.Q4_K_M.gguf')).toBe('my-tune.q4_k_m')
        expect(suggestOllamaModelName('C:\\x\\llama 3 (fine tuned).gguf'.split('\\').pop()!)).toBe('llama-3-fine-tuned')
        expect(suggestOllamaModelName('---.gguf')).toBe('my-model')
        expect(ollamaModelNameProblem(suggestOllamaModelName('/m/My-Tune.Q4_K_M.gguf'))).toBe('')
    })

    test('names Ollama takes', () => {
        expect(ollamaModelNameProblem('my-model')).toBe('')
        expect(ollamaModelNameProblem('my-model:v2')).toBe('')
        expect(ollamaModelNameProblem('')).toMatch(/Give the model a name/)
        expect(ollamaModelNameProblem('Bad Name!')).toMatch(/letters, numbers/)
        expect(ollamaModelNameProblem('-starts-with-dash')).toMatch(/letters, numbers/)
    })

    test('installed means the same name, with :latest when there is no tag', () => {
        expect(ollamaModelInstalled('my-model', ['my-model:latest'])).toBe(true)
        expect(ollamaModelInstalled('my-model:latest', ['my-model'])).toBe(true)
        expect(ollamaModelInstalled('my-model:v2', ['my-model:latest'])).toBe(false)
        expect(ollamaModelInstalled('other', ['my-model:latest'])).toBe(false)
    })

    test('stop words from /api/show parameters', () => {
        const parameters = 'num_ctx                        16384\nstop                           "<|im_start|>"\nstop                           "<|im_end|>"\nstop "say \\"bye\\""'
        expect(parseOllamaStopWords(parameters)).toEqual(['<|im_start|>', '<|im_end|>', 'say "bye"'])
        expect(parseOllamaStopWords(undefined)).toEqual([])
    })

    test('error text and sizes', () => {
        expect(ollamaErrorText('{"error":"invalid model name"}')).toBe('invalid model name')
        expect(ollamaErrorText('Bad Gateway')).toBe('Bad Gateway')
        expect(formatModelBytes(1_650_000_000)).toBe('1.65 GB')
        expect(formatModelBytes(512_000_000)).toBe('512 MB')
        expect(formatModelBytes(20_000)).toBe('20 KB')
    })
})

describe('uploadOllamaModel', () => {
    test('checks, sends, creates, then reports tools', async () => {
        const { deps, calls } = fakeOllama({
            'HEAD /api/blobs/': { status: 404 },
            'POST /api/blobs/': { status: 201 },
            'POST /api/create': { status: 200, lines: CREATED },
            'POST /api/show': { status: 200, body: showWithTools },
        })
        const progress: OllamaUploadProgress[] = []
        const result = await uploadOllamaModel(upload(), p => progress.push(p), { deps })

        expect(result).toEqual({ name: 'my-tune', capabilities: ['completion', 'tools'], canCallTools: true, alreadyOnServer: false })
        expect(calls.map(c => `${c.method} ${c.url}`)).toEqual([
            `HEAD http://192.0.2.10:11434/api/blobs/sha256:${'ab'.repeat(32)}`,
            `POST http://192.0.2.10:11434/api/blobs/sha256:${'ab'.repeat(32)}`,
            'POST http://192.0.2.10:11434/api/create',
            'POST http://192.0.2.10:11434/api/show',
        ])
        expect(calls[1].options.filePath).toBe('/models/My-Tune.Q4_K_M.gguf')
        expect(calls[2].options.json).toEqual({
            model: 'my-tune',
            files: { 'My-Tune.Q4_K_M.gguf': `sha256:${'ab'.repeat(32)}` },
            parameters: { num_ctx: 16384 },
            stream: true,
        })
        expect(progress.filter(p => p.phase === 'checking').map(p => p.done)).toEqual([0, 1000, 3000])
        expect(progress.filter(p => p.phase === 'uploading').map(p => p.done)).toEqual([0, 1500, 3000])
        expect(progress.filter(p => p.phase === 'creating').map(p => p.status)).toEqual([undefined, 'parsing GGUF', 'using existing layer', 'writing manifest'])
    })

    test('a file the server has already is not sent again', async () => {
        const { deps, calls } = fakeOllama({
            'HEAD /api/blobs/': { status: 200 },
            'POST /api/create': { status: 200, lines: CREATED },
            'POST /api/show': { status: 200, body: showWithTools },
        })
        const result = await uploadOllamaModel(upload(), () => undefined, { deps })
        expect(result.alreadyOnServer).toBe(true)
        expect(calls.some(c => c.method === 'POST' && c.url.includes('/api/blobs/'))).toBe(false)
    })

    test('copies the chat template and stop words of an installed model', async () => {
        const { deps, calls } = fakeOllama({
            'POST /api/show': { status: 200, body: JSON.stringify({ template: '{{ .Prompt }}', parameters: 'stop "<|im_end|>"', capabilities: ['completion', 'tools'] }) },
            'HEAD /api/blobs/': { status: 404 },
            'POST /api/blobs/': { status: 201 },
            'POST /api/create': { status: 200, lines: CREATED },
        })
        await uploadOllamaModel(upload({ templateFrom: 'qwen2.5-coder:3b' }), () => undefined, { deps })
        expect(calls[0].options.json).toEqual({ model: 'qwen2.5-coder:3b' })
        const create = calls.find(c => c.url.endsWith('/api/create'))!
        expect(create.options.json).toMatchObject({ template: '{{ .Prompt }}', parameters: { num_ctx: 16384, stop: ['<|im_end|>'] } })
    })

    test('a model without tools says so', async () => {
        const { deps } = fakeOllama({
            'HEAD /api/blobs/': { status: 200 },
            'POST /api/create': { status: 200, lines: CREATED },
            'POST /api/show': { status: 200, body: JSON.stringify({ capabilities: ['completion'] }) },
        })
        const result = await uploadOllamaModel(upload(), () => undefined, { deps })
        expect(result.canCallTools).toBe(false)
    })

    test('refuses a file that is not GGUF before sending anything', async () => {
        const { deps, calls } = fakeOllama({}, { size: 3000, start: 'PK\u0003\u0004' })
        await expect(uploadOllamaModel(upload(), () => undefined, { deps })).rejects.toThrow(/isn't a GGUF model file/)
        expect(calls).toEqual([])
    })

    test('refuses a bad name before reading the file', async () => {
        const { deps, calls } = fakeOllama({})
        await expect(uploadOllamaModel(upload({ name: 'Bad Name!' }), () => undefined, { deps })).rejects.toThrow(/letters, numbers/)
        expect(calls).toEqual([])
    })

    test('a template model that does not exist stops it before the upload', async () => {
        const { deps, calls } = fakeOllama({ 'POST /api/show': { status: 404, body: '{"error":"model not found"}' } })
        await expect(uploadOllamaModel(upload({ templateFrom: 'nope' }), () => undefined, { deps })).rejects.toThrow('Ollama has no model named nope.')
        expect(calls.map(c => c.url)).toEqual(['http://192.0.2.10:11434/api/show'])
    })

    test('an error line from /api/create is the message', async () => {
        const { deps } = fakeOllama({
            'HEAD /api/blobs/': { status: 200 },
            'POST /api/create': { status: 200, lines: ['{"status":"parsing GGUF"}', '{"error":"unsupported file type [116 104 105 115]"}'] },
        })
        await expect(uploadOllamaModel(upload(), () => undefined, { deps })).rejects.toThrow('Ollama couldn\'t create my-tune: unsupported file type [116 104 105 115]')
    })

    test('a refused file says what the server said', async () => {
        const { deps } = fakeOllama({
            'HEAD /api/blobs/': { status: 404 },
            'POST /api/blobs/': { status: 400, body: '{"error":"digest mismatch"}' },
        })
        await expect(uploadOllamaModel(upload(), () => undefined, { deps })).rejects.toThrow('Ollama didn\'t take the file: digest mismatch')
    })

    test('an unreachable server names the address', async () => {
        const { deps } = fakeOllama({})
        deps.request = async () => {
            throw new Error('connect ECONNREFUSED 192.0.2.10:11434')
        }
        await expect(uploadOllamaModel(upload(), () => undefined, { deps })).rejects.toThrow(/Can't reach Ollama at http:\/\/192\.0\.2\.10:11434: connect ECONNREFUSED/)
    })

    test('cancelling while checking stops before anything is sent', async () => {
        const { deps, calls } = fakeOllama({})
        const controller = new AbortController()
        deps.hashFile = async () => {
            controller.abort()
            throw new Error(OLLAMA_UPLOAD_CANCELLED)
        }
        await expect(uploadOllamaModel(upload(), () => undefined, { signal: controller.signal, deps })).rejects.toThrow(OLLAMA_UPLOAD_CANCELLED)
        expect(calls).toEqual([])
    })

    test('cancelling during the upload keeps the cancel message', async () => {
        const { deps } = fakeOllama({ 'HEAD /api/blobs/': { status: 404 } })
        const request = deps.request
        deps.request = async (method, url, options) => {
            if (method === 'POST') {
                throw new Error(OLLAMA_UPLOAD_CANCELLED)
            }
            return request(method, url, options)
        }
        await expect(uploadOllamaModel(upload(), () => undefined, { deps })).rejects.toThrow(OLLAMA_UPLOAD_CANCELLED)
    })
})
