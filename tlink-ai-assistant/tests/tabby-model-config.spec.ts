import {
    escapeTomlString,
    isTabbyModelPath,
    isValidTabbyModelId,
    tabbyModelFileState,
    normalizeTabbyChatServerEndpoint,
    parseTabbyChatServer,
    parseTabbyModelConfigToml,
    tabbyChatServerProblem,
    removeTabbyModelSections,
    renderTabbyModelSections,
    tabbyModelKind,
} from '../src/utils/tabby-model-config.utils'

const config = [
    '# mine',
    '[server]',
    'port = 1',
    '',
    '[model.completion.local]',
    'model_id = "StarCoder-1B"',
    '',
    '[model.chat.local]',
    'model_id = "Qwen2-1.5B-Instruct"',
    '[model.embedding.local]',
    'model_id = "Nomic-Embed-Text"',
    '[other]',
    'x = 2',
    '',
].join('\n')

describe('~/.tabby/config.toml model sections', () => {
    test('reads the model of each [model.*.local] section', () => {
        expect(parseTabbyModelConfigToml(config)).toEqual({ completion: 'StarCoder-1B', chat: 'Qwen2-1.5B-Instruct', embedding: 'Nomic-Embed-Text' })
        expect(parseTabbyModelConfigToml('')).toEqual({})
        expect(parseTabbyModelConfigToml('[server]\nmodel_id = "not-a-model-section"')).toEqual({})
    })

    test('removing the sections keeps everything else', () => {
        const rest = removeTabbyModelSections(config)
        expect(rest).toBe('# mine\n[server]\nport = 1\n\n[other]\nx = 2')
    })

    test('rendered sections read back the same, quotes and backslashes escaped', () => {
        const models = { completion: 'A"b', chat: 'C\\d', embedding: 'E' }
        const text = renderTabbyModelSections(models)
        expect(text).toContain('model_id = "A\\"b"')
        expect(escapeTomlString('a"b\\c')).toBe('a\\"b\\\\c')
        const plain = { completion: 'StarCoder-1B', chat: 'Qwen2-1.5B-Instruct', embedding: 'Nomic-Embed-Text' }
        expect(parseTabbyModelConfigToml(`${removeTabbyModelSections(config)}\n\n${renderTabbyModelSections(plain)}`)).toEqual(plain)
    })
})

describe('chat passed on to your own model server ([model.chat.http])', () => {
    const forwarding = [
        '[model.completion.local]',
        'model_id = "StarCoder-1B"',
        '',
        '[model.chat.http]',
        'kind = "openai/chat"',
        'model_name = "llama3.1:8b"',
        'api_endpoint = "http://localhost:11434/v1"',
        'api_key = "k\\"1"',
        '',
        '[server]',
        'port = 1',
    ].join('\n')

    test('reads the server, its model, and a key added by hand', () => {
        expect(parseTabbyChatServer(forwarding)).toEqual({ endpoint: 'http://localhost:11434/v1', model: 'llama3.1:8b', apiKey: 'k"1' })
        expect(parseTabbyChatServer(config)).toBeUndefined()
        expect(parseTabbyChatServer('[model.chat.http]\nkind = "openai/chat"')).toBeUndefined()
    })

    test('writing the model sections replaces it, so a kind never has two (Tabby won\'t start then)', () => {
        expect(removeTabbyModelSections(forwarding)).toBe('[server]\nport = 1')
        const models = { completion: 'StarCoder-1B', chat: 'Qwen2-1.5B-Instruct', embedding: 'Nomic-Embed-Text' }
        const local = renderTabbyModelSections(models)
        expect(local).toContain('[model.chat.local]')
        expect(local).not.toContain('[model.chat.http]')
        const passedOn = renderTabbyModelSections(models, { endpoint: 'http://localhost:11434', model: ' llama3.1:8b ', apiKey: 'k"1' })
        expect(passedOn).not.toContain('[model.chat.local]')
        expect(passedOn).toContain('[model.chat.http]\nkind = "openai/chat"\nmodel_name = "llama3.1:8b"\napi_endpoint = "http://localhost:11434/v1"\napi_key = "k\\"1"')
        expect(parseTabbyChatServer(passedOn)).toEqual({ endpoint: 'http://localhost:11434/v1', model: 'llama3.1:8b', apiKey: 'k"1' })
        // The other kinds stay Tabby's own models.
        expect(parseTabbyModelConfigToml(passedOn)).toEqual({ completion: 'StarCoder-1B', embedding: 'Nomic-Embed-Text' })
    })

    test('an address without a path gets /v1', () => {
        expect(normalizeTabbyChatServerEndpoint(' http://localhost:11434/ ')).toBe('http://localhost:11434/v1')
        expect(normalizeTabbyChatServerEndpoint('http://192.0.2.10:8000/v1')).toBe('http://192.0.2.10:8000/v1')
        expect(normalizeTabbyChatServerEndpoint('https://llm.example.net/openai/v1/')).toBe('https://llm.example.net/openai/v1')
    })

    test('says what is missing', () => {
        expect(tabbyChatServerProblem({ endpoint: 'http://localhost:11434/v1', model: 'llama3.1:8b' })).toBe('')
        expect(tabbyChatServerProblem({ endpoint: 'localhost:11434', model: 'llama3.1:8b' })).toMatch(/starting with http/)
        expect(tabbyChatServerProblem({ endpoint: 'http://localhost:11434/v1', model: ' ' })).toMatch(/model's name/)
        expect(tabbyChatServerProblem({ endpoint: 'http://localhost:11434/v1', model: 'a\nb' })).toMatch(/model's name/)
    })
})

describe('tabbyModelFileState', () => {
    test('ready when a model file is there', () => {
        expect(tabbyModelFileState([{ name: 'model-00001-of-00001.gguf', size: 1300 }])).toBe('ready')
        expect(tabbyModelFileState([{ name: 'model.gguf', size: 1300 }])).toBe('ready')
    })
    test('a download cut short is not ready', () => {
        expect(tabbyModelFileState([{ name: 'model-00001-of-00001.gguf.tmp', size: 20 }])).toBe('partial')
    })
    test('an empty folder, or an empty file, is missing', () => {
        expect(tabbyModelFileState([])).toBe('missing')
        expect(tabbyModelFileState([{ name: 'model-00001-of-00001.gguf', size: 0 }])).toBe('missing')
        expect(tabbyModelFileState([{ name: 'README.md', size: 10 }])).toBe('missing')
    })
})

describe('isTabbyModelPath', () => {
    test('a folder on disk, not a model to download', () => {
        expect(isTabbyModelPath('/Users/me/models/my-finetune')).toBe(true)
        expect(isTabbyModelPath('~/models/my-finetune')).toBe(true)
        expect(isTabbyModelPath('C:\\models\\my-finetune')).toBe(true)
        expect(isTabbyModelPath('TabbyML/Qwen2-1.5B-Instruct')).toBe(false)
        expect(isTabbyModelPath('Qwen2-1.5B-Instruct')).toBe(false)
    })
})

describe('tabbyModelKind', () => {
    const catalog = [{ id: 'CodeQwen-7B', kind: 'chat' as const }]
    test('the catalog wins; otherwise the name decides', () => {
        expect(tabbyModelKind('codeqwen-7b', catalog)).toBe('chat')
        expect(tabbyModelKind('Nomic-Embed-Text', catalog)).toBe('embedding')
        expect(tabbyModelKind('jina-x', catalog)).toBe('embedding')
        expect(tabbyModelKind('Foo-Instruct', catalog)).toBe('chat')
        expect(tabbyModelKind('StarCoder-1B', catalog)).toBe('completion')
        expect(tabbyModelKind('', catalog)).toBe('completion')
    })
})

describe('isValidTabbyModelId', () => {
    test('only characters safe on a command line', () => {
        expect(isValidTabbyModelId('TabbyML/StarCoder-1B')).toBe(true)
        expect(isValidTabbyModelId('ok.v1_2-3')).toBe(true)
        expect(isValidTabbyModelId('a b')).toBe(false)
        expect(isValidTabbyModelId('x;rm')).toBe(false)
        expect(isValidTabbyModelId('')).toBe(false)
    })
})
