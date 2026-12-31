/**
 * Tabby's model choices in ~/.tlinkAI/config.toml (the [model.*.local]
 * sections, and [model.chat.http] when chat goes to another model server)
 * and how a model id is classified. Pure text handling, moved out
 * of ProviderConfigComponent so it can be tested; the component reads and
 * writes the file.
 */

export type TabbyModelKind = 'completion' | 'chat' | 'embedding';

export interface TabbyModelConfigSelection {
    completion: string;
    chat: string;
    embedding: string;
}

const MODEL_SECTIONS: Record<string, TabbyModelKind> = {
    'model.completion.local': 'completion',
    'model.chat.local': 'chat',
    'model.embedding.local': 'embedding',
};

// A kind can't have both a .local and an .http section (Tabby then refuses
// to start), so writing the model sections replaces both.
const HTTP_SECTIONS = ['model.completion.http', 'model.chat.http', 'model.embedding.http'];

/**
 * Chat passed on to another model server with an OpenAI-compatible API
 * (Ollama, vLLM, LM Studio…): Tabby's [model.chat.http] section.
 */
export interface TabbyChatServer {
    /** The server's OpenAI-compatible base address, e.g. http://localhost:11434/v1. */
    endpoint: string;
    /** The model's name on that server; Tabby passes it on. */
    model: string;
    /** Kept as found in the file (added there by hand); the page doesn't show it. */
    apiKey?: string;
}

function unescapeTomlString(raw: string): string {
    return raw.replace(/\\(["\\])/g, '$1');
}

/** The [model.chat.http] section, when the file has one with an address. */
export function parseTabbyChatServer(content: string): TabbyChatServer | undefined {
    const values: Record<string, string> = {};
    let inSection = false;
    String(content || '').split(/\r?\n/).forEach(line => {
        const sectionMatch = line.match(/^\s*\[([^\]]+)\]\s*$/);
        if (sectionMatch) {
            inSection = sectionMatch[1].trim() === 'model.chat.http';
            return;
        }
        const valueMatch = inSection ? line.match(/^\s*([A-Za-z_]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/) : null;
        if (valueMatch) {
            values[valueMatch[1]] = unescapeTomlString(valueMatch[2]);
        }
    });
    if (!values.api_endpoint) {
        return undefined;
    }
    return {
        endpoint: values.api_endpoint,
        model: values.model_name || '',
        ...values.api_key ? { apiKey: values.api_key } : {},
    };
}

/**
 * The address as Tabby needs it: an address with no path gets /v1, where
 * Ollama, vLLM and LM Studio serve their OpenAI-compatible API (Tabby adds
 * /chat/completions itself).
 */
export function normalizeTabbyChatServerEndpoint(raw: string): string {
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    return /^https?:\/\/[^/]+$/i.test(trimmed) ? `${trimmed}/v1` : trimmed;
}

/** Why the chat server can't be saved; '' when it can. */
export function tabbyChatServerProblem(server: TabbyChatServer): string {
    const endpoint = String(server.endpoint || '').trim();
    if (!/^https?:\/\/[^\s"]+$/i.test(endpoint)) {
        return 'Enter the model server\'s address, starting with http:// or https:// (for Ollama on this computer: http://localhost:11434/v1).';
    }
    const model = String(server.model || '').trim();
    if (!model || /["\r\n]/.test(model)) {
        return 'Enter the model\'s name as the model server knows it (for Ollama, as `ollama list` shows it).';
    }
    return '';
}

/** The model_id of each [model.<kind>.local] section that has one. */
export function parseTabbyModelConfigToml(content: string): Partial<TabbyModelConfigSelection> {
    const parsed: Partial<TabbyModelConfigSelection> = {};
    if (!content) {
        return parsed;
    }

    let currentSection = '';
    const lines = content.split(/\r?\n/);
    lines.forEach(line => {
        const sectionMatch = line.match(/^\s*\[([^\]]+)\]\s*$/);
        if (sectionMatch) {
            currentSection = sectionMatch[1].trim();
            return;
        }

        const modelIdMatch = line.match(/^\s*model_id\s*=\s*"([^"]+)"\s*$/);
        if (!modelIdMatch) {
            return;
        }

        const modelId = modelIdMatch[1].trim();
        if (!modelId) {
            return;
        }

        const kind = MODEL_SECTIONS[currentSection];
        if (kind) {
            parsed[kind] = modelId;
        }
    });

    return parsed;
}

/** The file without its [model.<kind>.local] sections; everything else is kept. */
export function removeTabbyModelSections(content: string): string {
    let output = String(content || '');

    [...Object.keys(MODEL_SECTIONS), ...HTTP_SECTIONS].forEach(section => {
        const escaped = section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const blockRegex = new RegExp(`\\[${escaped}\\][\\s\\S]*?(?=\\r?\\n\\[[^\\]]+\\]|$)`, 'g');
        output = output.replace(blockRegex, '');
    });

    return output
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]+\n/g, '\n')
        .trim();
}

export function escapeTomlString(raw: string): string {
    return String(raw || '')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"');
}

/** The model sections; with `chatServer`, chat goes to that server instead of a model of Tabby's own. */
export function renderTabbyModelSections(models: TabbyModelConfigSelection, chatServer?: TabbyChatServer): string {
    const chat = chatServer
        ? [
            '[model.chat.http]',
            'kind = "openai/chat"',
            `model_name = "${escapeTomlString(chatServer.model.trim())}"`,
            `api_endpoint = "${escapeTomlString(normalizeTabbyChatServerEndpoint(chatServer.endpoint))}"`,
            ...chatServer.apiKey ? [`api_key = "${escapeTomlString(chatServer.apiKey)}"`] : [],
        ]
        : [
            '[model.chat.local]',
            `model_id = "${escapeTomlString(models.chat)}"`,
        ];
    return [
        '[model.completion.local]',
        `model_id = "${escapeTomlString(models.completion)}"`,
        '',
        ...chat,
        '',
        '[model.embedding.local]',
        `model_id = "${escapeTomlString(models.embedding)}"`
    ].join('\n');
}

/** Kind of a model: from the catalog when it's listed there, otherwise guessed from the name. */
export function tabbyModelKind(modelId: string, catalog: ReadonlyArray<{ id: string; kind: TabbyModelKind }>): TabbyModelKind {
    const value = String(modelId || '').trim();
    const normalized = value.toLowerCase();
    const fromCatalog = catalog.find(m => m.id.toLowerCase() === normalized);
    if (fromCatalog) {
        return fromCatalog.kind;
    }

    if (
        normalized.includes('embed') ||
        normalized.includes('embedding') ||
        normalized.includes('nomic') ||
        normalized.includes('jina')
    ) {
        return 'embedding';
    }

    if (normalized.includes('chat') || normalized.includes('instruct')) {
        return 'chat';
    }

    return 'completion';
}

/**
 * A model given as a folder on disk (your own GGUF file in Tabby's layout:
 * tabby.json and ggml/model-00001-of-00001.gguf), not a model to download.
 */
export function isTabbyModelPath(modelId: string): boolean {
    return /^(\/|~\/|[A-Za-z]:[\\/])/.test(String(modelId || '').trim());
}

/** Whether a model's file is on disk: `ready`, a download cut short (`partial`), or gone (`missing`). */
export type TabbyModelFileState = 'ready' | 'partial' | 'missing';

/**
 * From the files in a model's ggml folder. Tabby keeps the model as
 * model-00001-of-00001.gguf (older versions: model.gguf), and a download in
 * progress or cut short as a .gguf.tmp file. An empty file is not a model.
 */
export function tabbyModelFileState(ggmlFiles: { name: string; size: number }[]): TabbyModelFileState {
    if (ggmlFiles.some(f => /\.gguf$/i.test(f.name) && f.size > 0)) {
        return 'ready';
    }
    if (ggmlFiles.some(f => /\.gguf\.tmp$/i.test(f.name))) {
        return 'partial';
    }
    return 'missing';
}

/** Safe to put on a `tabby download --model …` command line. */
export function isValidTabbyModelId(modelId: string): boolean {
    return /^[A-Za-z0-9._/-]+$/.test(String(modelId || '').trim());
}
