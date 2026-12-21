/**
 * API成本计算工具类
 * 提供各AI提供商的API调用成本估算功能
 */
import { AiModelPrice, aiUsageCost, findAiModelPrice } from 'tlink-core';

/**
 * AI提供商类型
 *
 * Provider list mirrors the registered providers in
 * src/services/providers/ — a provider without rows in the shared price
 * table (tlink-core aiPricing.ts) falls back to its provider default
 * below, or to no cost at all. We prefer "no cost shown" over "made-up
 * cost".
 */
export type AIProvider =
    | 'openai'
    | 'anthropic'
    | 'minimax'
    | 'glm'
    | 'groq'
    | 'vllm'
    | 'ollama'
    | 'tabby'
    | 'tlink-agent'
    | 'tlink-proxy'
    | 'openai-compatible';

/**
 * 模型定价信息
 */
export interface ModelPricing {
    provider: AIProvider;
    model: string;
    inputPricePerMillion: number;  // 每百万输入token的价格（美元）
    outputPricePerMillion: number; // 每百万输出token的价格（美元）
    /** Higher rates once one request's prompt is over `above` tokens (Claude Haiku 5.5). */
    longPrompt?: { above: number; input: number; output: number };
}

/**
 * Token使用信息
 */
export interface TokenUsage {
    inputTokens: number;
    outputTokens: number;
}

/**
 * 成本计算结果
 */
export interface CostResult {
    inputCost: number;       // 输入成本（美元）
    outputCost: number;      // 输出成本（美元）
    totalCost: number;       // 总成本（美元）
    inputPricePerMillion: number;
    outputPricePerMillion: number;
}

/**
 * A row of the shared price table (tlink-core aiPricing.ts, also used by
 * AI Chat) in this plugin's shape. Self-hosted providers (vllm, ollama,
 * tabby) have no rows; their provider default below is free.
 */
function toModelPricing(row: AiModelPrice): ModelPricing {
    return {
        provider: row.provider as AIProvider,
        model: row.model,
        inputPricePerMillion: row.input,
        outputPricePerMillion: row.output,
        ...(row.longPrompt ? { longPrompt: row.longPrompt } : {}),
    };
}

// 自定义定价表（可扩展）
let customPricing: ModelPricing[] = [];

/**
 * 设置自定义模型定价
 */
export function setCustomPricing(pricing: ModelPricing[]): void {
    customPricing = [...pricing];
}

/**
 * 获取模型定价信息
 *
 * Lookup order:
 *   1. Exact match on customPricing
 *   2. The provider's row in the shared table, "loose" match (handles SKU
 *      drift like "claude-3-5-sonnet-20241022" → "claude-3-5-sonnet",
 *      but not a later version: "claude-opus-4-6" is not "claude-opus-4")
 *   3. Provider-level default
 *   4. undefined (caller surfaces $0)
 */
export function getModelPricing(provider: AIProvider, model: string): ModelPricing | undefined {
    const custom = customPricing.find(p => p.provider === provider && p.model === model);
    if (custom) {return custom;}

    const row = findAiModelPrice(model, { provider, match: 'loose' });
    if (row) {return toModelPricing(row);}

    return getDefaultPricingForProvider(provider);
}

/**
 * 获取提供商的默认定价
 */
function getDefaultPricingForProvider(provider: AIProvider): ModelPricing | undefined {
    // Conservative defaults — when we have no specific model match,
    // fall back to a number that's roughly representative of the
    // provider's mid-tier model. Self-hosted providers (vllm/ollama/
    // tabby) report 0 because the user is paying for hardware/power,
    // not per-token. tlink-* are routed through our own cloud and
    // billed via the user's NexTerm plan, not by-token here.
    const providerDefaults: Record<AIProvider, Partial<ModelPricing>> = {
        'openai': { inputPricePerMillion: 2.5, outputPricePerMillion: 10 },
        'anthropic': { inputPricePerMillion: 3, outputPricePerMillion: 15 },
        'groq': { inputPricePerMillion: 0.59, outputPricePerMillion: 0.79 },
        'minimax': { inputPricePerMillion: 0.5, outputPricePerMillion: 0.5 },
        'glm': { inputPricePerMillion: 0.5, outputPricePerMillion: 1 },
        'vllm': { inputPricePerMillion: 0, outputPricePerMillion: 0 },
        'ollama': { inputPricePerMillion: 0, outputPricePerMillion: 0 },
        'tabby': { inputPricePerMillion: 0, outputPricePerMillion: 0 },
        'tlink-agent': { inputPricePerMillion: 0, outputPricePerMillion: 0 },
        'tlink-proxy': { inputPricePerMillion: 0, outputPricePerMillion: 0 },
        'openai-compatible': { inputPricePerMillion: 1, outputPricePerMillion: 2 }
    };

    const defaults = providerDefaults[provider];
    if (defaults) {
        return {
            provider,
            model: 'default',
            inputPricePerMillion: defaults.inputPricePerMillion ?? 1,
            outputPricePerMillion: defaults.outputPricePerMillion ?? 2
        };
    }

    return undefined;
}

/**
 * 计算API调用成本
 * @param provider AI提供商
 * @param model 模型名称
 * @param usage Token使用情况
 * @returns 成本计算结果
 */
export function calculateCost(
    provider: AIProvider,
    model: string,
    usage: TokenUsage
): CostResult {
    const pricing = getModelPricing(provider, model);

    if (!pricing) {
        // 未知提供商，返回零成本
        return {
            inputCost: 0,
            outputCost: 0,
            totalCost: 0,
            inputPricePerMillion: 0,
            outputPricePerMillion: 0
        };
    }

    // A long prompt (Claude Haiku 5.5: over 100K tokens) bills both at the long-prompt rates.
    const long = pricing.longPrompt && usage.inputTokens > pricing.longPrompt.above ? pricing.longPrompt : null;
    const inputPricePerMillion = long ? long.input : pricing.inputPricePerMillion;
    const outputPricePerMillion = long ? long.output : pricing.outputPricePerMillion;
    const inputCost = aiUsageCost({ input: inputPricePerMillion, output: 0 }, { input: usage.inputTokens });
    const outputCost = aiUsageCost({ input: 0, output: outputPricePerMillion }, { output: usage.outputTokens });

    return {
        inputCost: Math.round(inputCost * 1000000) / 1000000, // 保留6位小数
        outputCost: Math.round(outputCost * 1000000) / 1000000,
        totalCost: Math.round((inputCost + outputCost) * 1000000) / 1000000,
        inputPricePerMillion,
        outputPricePerMillion
    };
}

/**
 * 计算摘要生成成本
 */
export function calculateSummaryCost(
    provider: AIProvider,
    model: string,
    originalMessageCount: number,
    tokensUsed: number
): CostResult {
    // 摘要生成主要是输入成本
    const pricing = getModelPricing(provider, model);

    if (!pricing) {
        return {
            inputCost: 0,
            outputCost: 0,
            totalCost: 0,
            inputPricePerMillion: 0,
            outputPricePerMillion: 0
        };
    }

    // 估算摘要的输入和输出token（假设输出占输入的5%）
    const estimatedInputTokens = tokensUsed;
    const estimatedOutputTokens = Math.floor(tokensUsed * 0.05);

    return calculateCost(provider, model, {
        inputTokens: estimatedInputTokens,
        outputTokens: estimatedOutputTokens
    });
}

/**
 * 格式化成本为可读字符串
 */
export function formatCost(cost: number): string {
    if (cost < 0.001) {
        return `$${(cost * 1000000).toFixed(2)}`;
    } else if (cost < 1) {
        return `$${cost.toFixed(4)}`;
    } else {
        return `$${cost.toFixed(2)}`;
    }
}

/**
 * 格式化成本详细信息
 */
export function formatCostDetail(result: CostResult): string {
    const parts: string[] = [];

    if (result.inputCost > 0) {
        parts.push(`输入: ${formatCost(result.inputCost)}`);
    }
    if (result.outputCost > 0) {
        parts.push(`输出: ${formatCost(result.outputCost)}`);
    }

    return parts.join(', ') + ` (总计: ${formatCost(result.totalCost)})`;
}

/**
 * 估算消息的Token数量
 */
export function estimateTokenCount(text: string): number {
    // 粗略估算：1个Token约等于4个字符（英文）
    // 中文：1个Token约等于1.5个字符
    const chineseCharCount = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
    const englishCharCount = text.length - chineseCharCount;

    return Math.ceil(chineseCharCount / 1.5 + englishCharCount / 4);
}

/**
 * Settings-pane cost preview lookup: the provider's row in the shared
 * price table with a "strict" match (the id, a dated copy, -latest, or
 * Groq's -versatile / -instant name), or null. Unlike `getModelPricing`
 * there is no provider-default fallback: the preview only quotes prices
 * the table really has. "claude-opus-4-6" is not "claude-opus-4", "o1-pro"
 * is not "o1", "glm-4-flash" is not "glm-4".
 *
 * Accepts loose string types because the settings component works with
 * provider IDs that aren't all in the `AIProvider` union (e.g.
 * `ollama-cloud`, `tlink-agentic`); unknown IDs simply miss the table.
 */
export function getProviderPricing(providerId: string, modelId: string): ModelPricing | null {
    if (!providerId || !modelId) {return null;}
    const row = findAiModelPrice(String(modelId), { provider: providerId, match: 'strict' });
    return row && (row.input > 0 || row.output > 0) ? toModelPricing(row) : null;
}

/**
 * 计算批量请求的总成本
 */
export function calculateBatchCost(
    provider: AIProvider,
    model: string,
    requests: TokenUsage[]
): CostResult {
    const totalUsage = requests.reduce(
        (acc, usage) => ({
            inputTokens: acc.inputTokens + usage.inputTokens,
            outputTokens: acc.outputTokens + usage.outputTokens
        }),
        { inputTokens: 0, outputTokens: 0 }
    );

    return calculateCost(provider, model, totalUsage);
}
