import * as path from 'path'
import {
    TABBY_MODEL_CATALOG,
    formatGb,
    recommendedTabbyModel,
    sortTabbyModelsBySize,
    tabbyModelDownloadGb,
    tabbyModelFolderToRemove,
    tabbyModelMemoryGb,
    tabbyModelOptionLabel,
    tabbyModelRemovalBlocker,
    tabbyServerMemoryGb,
} from '../src/utils/tabby-model-guide.utils'

describe('model sizes', () => {
    test('every catalog model has a download size', () => {
        for (const entry of TABBY_MODEL_CATALOG) {
            expect(entry.downloadGb).toBeGreaterThan(0)
        }
    })

    test('looked up by id, with or without TabbyML/, any case', () => {
        expect(tabbyModelDownloadGb('StarCoder-1B')).toBe(1.32)
        expect(tabbyModelDownloadGb('TabbyML/StarCoder-1B')).toBe(1.32)
        expect(tabbyModelDownloadGb('qwen2.5-coder-7b-instruct')).toBe(8.10)
        expect(tabbyModelDownloadGb('someone/custom-model')).toBeNull()
    })

    test('formatting', () => {
        expect(formatGb(1.32)).toBe('1.3 GB')
        expect(formatGb(0.15)).toBe('0.1 GB') // rounds, never "0.0"
        expect(formatGb(0.04)).toBe('0.1 GB')
        expect(formatGb(15.7)).toBe('16 GB')
        expect(formatGb(null)).toBe('')
    })

    test('memory: the file plus room for the conversation; the picks add up', () => {
        expect(tabbyModelMemoryGb('Qwen2.5-Coder-7B-Instruct', 'chat')).toBeCloseTo(9.1)
        expect(tabbyModelMemoryGb('StarCoder-1B', 'completion')).toBeCloseTo(1.82)
        const active = { completion: 'StarCoder-1B', chat: 'Qwen2-1.5B-Instruct', embedding: 'Nomic-Embed-Text' }
        expect(tabbyServerMemoryGb(active, false)).toBeCloseTo(1.82 + 2.65 + 0.25)
        // Chat on another model server costs this one nothing.
        expect(tabbyServerMemoryGb(active, true)).toBeCloseTo(1.82 + 0.25)
    })
})

describe('recommendations', () => {
    const chatIds = TABBY_MODEL_CATALOG.filter(m => m.kind === 'chat').map(m => m.id)

    test('on a Mac (graphics), the chat model grows with memory', () => {
        expect(recommendedTabbyModel('chat', { platform: 'darwin', memoryGb: 8 })).toBe('Qwen2.5-Coder-1.5B-Instruct')
        expect(recommendedTabbyModel('chat', { platform: 'darwin', memoryGb: 16 })).toBe('Qwen2.5-Coder-7B-Instruct')
        expect(recommendedTabbyModel('chat', { platform: 'darwin', memoryGb: 24 })).toBe('Qwen2.5-Coder-7B-Instruct')
        expect(recommendedTabbyModel('chat', { platform: 'darwin', memoryGb: 36 })).toBe('Qwen2.5-Coder-14B-Instruct')
        expect(recommendedTabbyModel('chat', { platform: 'darwin', memoryGb: 64 })).toBe('Qwen2.5-Coder-32B-Instruct')
    })

    test('on the CPU (Windows, Linux) it stays small, whatever the memory: speed is the limit', () => {
        expect(recommendedTabbyModel('chat', { platform: 'win32', memoryGb: 64 })).toBe('Qwen2.5-Coder-1.5B-Instruct')
        expect(recommendedTabbyModel('chat', { platform: 'linux', memoryGb: 16 })).toBe('Qwen2.5-Coder-1.5B-Instruct')
        expect(recommendedTabbyModel('chat', { platform: 'win32', memoryGb: 4 })).toBe('Qwen2.5-Coder-0.5B-Instruct')
    })

    test('a recommended chat model always fits in memory with room to spare', () => {
        for (const platform of ['darwin', 'win32', 'linux']) {
            for (const memoryGb of [4, 6, 8, 12, 16, 18, 24, 32, 36, 48, 64, 96, 128]) {
                const pick = recommendedTabbyModel('chat', { platform, memoryGb })
                expect(chatIds).toContain(pick)
                expect(tabbyModelMemoryGb(pick, 'chat')!).toBeLessThan(memoryGb * 0.65)
            }
        }
    })

    test('completion and embedding: the small defaults', () => {
        expect(recommendedTabbyModel('completion', { platform: 'darwin', memoryGb: 64 })).toBe('StarCoder-1B')
        expect(recommendedTabbyModel('embedding', { platform: 'win32', memoryGb: 8 })).toBe('Nomic-Embed-Text')
    })
})

describe('dropdown entries', () => {
    test('labels', () => {
        expect(tabbyModelOptionLabel('Qwen2.5-Coder-7B-Instruct', { installed: true, recommended: true })).toBe('★ Qwen2.5-Coder-7B-Instruct · 8.1 GB (installed)')
        expect(tabbyModelOptionLabel('StarCoder-1B', { installed: false, recommended: false })).toBe('StarCoder-1B · 1.3 GB')
        expect(tabbyModelOptionLabel('someone/custom', { installed: true, recommended: false })).toBe('someone/custom (installed)')
    })

    test('smallest first, unknown models last', () => {
        expect(sortTabbyModelsBySize(['Qwen2.5-Coder-14B-Instruct', 'zz/custom', 'Qwen2-1.5B-Instruct', 'Qwen2.5-Coder-7B-Instruct', 'Qwen2.5-Coder-0.5B-Instruct']))
            .toEqual(['Qwen2.5-Coder-0.5B-Instruct', 'Qwen2-1.5B-Instruct', 'Qwen2.5-Coder-7B-Instruct', 'Qwen2.5-Coder-14B-Instruct', 'zz/custom'])
    })
})

describe('removing a model', () => {
    const models = { completion: 'StarCoder-1B', chat: 'TabbyML/Qwen2-1.5B-Instruct', embedding: 'Nomic-Embed-Text' }
    const picked = { models, chatFromServer: false }

    test('a model picked for a role must be replaced first', () => {
        expect(tabbyModelRemovalBlocker({ id: 'StarCoder-1B', vendor: 'TabbyML' }, picked, null)).toMatch(/^It's the Completion under Active server models/)
        expect(tabbyModelRemovalBlocker({ id: 'Qwen2-1.5B-Instruct', vendor: 'TabbyML' }, picked, null)).toMatch(/Chat model/)
        expect(tabbyModelRemovalBlocker({ id: 'Qwen2.5-Coder-7B-Instruct', vendor: 'TabbyML' }, picked, null)).toBeNull()
    })

    test('with chat on another model server, the chat pick is not in use', () => {
        expect(tabbyModelRemovalBlocker({ id: 'Qwen2-1.5B-Instruct', vendor: 'TabbyML' }, { models, chatFromServer: true }, null)).toBeNull()
    })

    test('picked away but still in config.toml: apply first', () => {
        const repicked = { models: { ...models, chat: 'Qwen2.5-Coder-7B-Instruct' }, chatFromServer: false }
        expect(tabbyModelRemovalBlocker({ id: 'Qwen2-1.5B-Instruct', vendor: 'TabbyML' }, repicked, picked)).toMatch(/^The server is still set to use it as the Chat model \(config.toml\)/)
        expect(tabbyModelRemovalBlocker({ id: 'Qwen2-1.5B-Instruct', vendor: 'TabbyML' }, repicked, repicked)).toBeNull()
    })

    test('the folder is <models>/<vendor>/<id>, never outside it', () => {
        const root = path.resolve('/home/a/.tlinkAI/models')
        expect(tabbyModelFolderToRemove(root, 'TabbyML', 'StarCoder-1B', path)).toBe(path.join(root, 'TabbyML', 'StarCoder-1B'))
        for (const [vendor, id] of [['..', 'x'], ['TabbyML', '..'], ['TabbyML', '../../.ssh'], ['a/b', 'c'], ['TabbyML', ''], ['TabbyML', 'a\\b']]) {
            expect(() => tabbyModelFolderToRemove(root, vendor, id, path)).toThrow()
        }
    })
})
