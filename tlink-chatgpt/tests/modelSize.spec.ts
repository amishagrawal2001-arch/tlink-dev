import { modelSizeBillions, smallModelNote } from '../src/utils/modelSize'

describe('modelSizeBillions', () => {
    it('reads the size from Ollama tags and model names', () => {
        expect(modelSizeBillions('qwen2.5-coder:3b')).toBe(3)
        expect(modelSizeBillions('llama3.2:1b-instruct-q4_K_M')).toBe(1)
        expect(modelSizeBillions('phi3:3.8b')).toBe(3.8)
        expect(modelSizeBillions('gemma3n:e2b')).toBe(2)
        expect(modelSizeBillions('Qwen2.5-0.5B-Instruct')).toBe(0.5)
        expect(modelSizeBillions('smollm2:135m')).toBe(0.135)
        expect(modelSizeBillions('llama3.1:8b')).toBe(8)
        expect(modelSizeBillions('qwen3:30b-a3b')).toBe(30)
    })

    // A version number in the name is not a size.
    it('is undefined when the name does not give a size', () => {
        for (const model of ['llama3.1:latest', 'qwen2.5-coder', 'claude-opus-5-5', 'gpt-4.1-mini', 'mixtral:8x7b', 'o3-mini', '']) {
            expect(modelSizeBillions(model)).toBeUndefined()
        }
    })
})

describe('smallModelNote', () => {
    it('warns for models of 4B or less', () => {
        expect(smallModelNote('qwen2.5-coder:3b')).toBe('qwen2.5-coder:3b is a small model (3B). In agent mode small models often call the wrong tool or make up names; for work on devices use one of 8B or more, and keep the MCP servers to the ones you need.')
        expect(smallModelNote('qwen3:4b')).not.toBe('')
    })

    it('says nothing for larger models or names without a size', () => {
        expect(smallModelNote('llama3.1:8b')).toBe('')
        expect(smallModelNote('qwen2.5:7b')).toBe('')
        expect(smallModelNote('claude-opus-5-5')).toBe('')
    })
})
