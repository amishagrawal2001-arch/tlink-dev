// Small models in agent mode. A 3B model offered terminals and MCP tools
// called an MCP tool with a device name it made up, then echoed the error
// until the loop guard stopped it; below about 7B the model, not the
// prompt, is the limit. The app says so instead of leaving it to guess.

/** Largest model size, in billions of parameters, that gets the hint. */
export const SMALL_MODEL_MAX_BILLIONS = 4

/**
 * The size a model's name gives, in billions of parameters: the Ollama
 * tag (`qwen2.5-coder:3b`, `llama3.2:1b-instruct-q4_K_M`, `gemma3n:e2b`)
 * or a size in the name (`Qwen2.5-0.5B-Instruct`, `smollm2:135m`).
 * Undefined when the name doesn't say, and for mixtures (`8x7b`), whose
 * size isn't one number.
 */
export function modelSizeBillions (model: string): number | undefined {
    const match = /(?:^|[:/_-])e?(\d+(?:\.\d+)?)([bm])(?=$|[-_:.])/i.exec(model.trim())
    if (!match) {
        return undefined
    }
    const size = Number(match[1]) / (match[2].toLowerCase() === 'm' ? 1000 : 1)
    return size > 0 ? size : undefined
}

/** The hint for a small model in agent mode, or '' when the name doesn't say it's small. */
export function smallModelNote (model: string): string {
    const size = modelSizeBillions(model)
    if (size === undefined || size > SMALL_MODEL_MAX_BILLIONS) {
        return ''
    }
    return `${model} is a small model (${size}B). In agent mode small models often call the wrong tool or make up names; for work on devices use one of 8B or more, and keep the MCP servers to the ones you need.`
}
