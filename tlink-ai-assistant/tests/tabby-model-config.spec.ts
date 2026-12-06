import {
    escapeTomlString,
    isValidTabbyModelId,
    parseTabbyModelConfigToml,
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
