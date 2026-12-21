/**
 * What the Models section tells people about the AI server's models: what
 * each role is for, how big each model is, what fits this computer, and
 * which installed models can be removed.
 */
import type { TabbyModelKind } from './tabby-model-config.utils';

export interface TabbyCatalogEntry {
    id: string;
    kind: TabbyModelKind;
    /** Download size in GB (all parts of the Q8_0 GGUF file the server downloads). */
    downloadGb: number;
}

/**
 * The server's model registry (github.com/TabbyML/registry-tabby,
 * models.json), with each model's download size as Hugging Face reported
 * it in December 2026. Every model there is the 8-bit (Q8_0) build.
 */
export const TABBY_MODEL_CATALOG: ReadonlyArray<TabbyCatalogEntry> = [
    { id: 'StarCoder-1B', kind: 'completion', downloadGb: 1.32 },
    { id: 'StarCoder-3B', kind: 'completion', downloadGb: 3.39 },
    { id: 'StarCoder-7B', kind: 'completion', downloadGb: 8.01 },
    { id: 'StarCoder2-3B', kind: 'completion', downloadGb: 3.22 },
    { id: 'StarCoder2-7B', kind: 'completion', downloadGb: 7.63 },
    { id: 'CodeLlama-7B', kind: 'completion', downloadGb: 7.16 },
    { id: 'CodeLlama-13B', kind: 'completion', downloadGb: 13.83 },
    { id: 'DeepSeekCoder-1.3B', kind: 'completion', downloadGb: 1.43 },
    { id: 'DeepSeekCoder-6.7B', kind: 'completion', downloadGb: 7.16 },
    { id: 'CodeGemma-2B', kind: 'completion', downloadGb: 2.67 },
    { id: 'CodeGemma-7B', kind: 'completion', downloadGb: 9.08 },
    { id: 'CodeQwen-7B', kind: 'completion', downloadGb: 7.71 },
    { id: 'Qwen2.5-Coder-0.5B', kind: 'completion', downloadGb: 0.53 },
    { id: 'Qwen2.5-Coder-1.5B', kind: 'completion', downloadGb: 1.65 },
    { id: 'Qwen2.5-Coder-3B', kind: 'completion', downloadGb: 3.29 },
    { id: 'Qwen2.5-Coder-7B', kind: 'completion', downloadGb: 8.10 },
    { id: 'Qwen2.5-Coder-14B', kind: 'completion', downloadGb: 15.70 },
    { id: 'Codestral-22B', kind: 'completion', downloadGb: 23.64 },
    { id: 'DeepSeek-Coder-V2-Lite', kind: 'completion', downloadGb: 16.70 },
    { id: 'Mistral-7B', kind: 'chat', downloadGb: 7.70 },
    { id: 'CodeGemma-7B-Instruct', kind: 'chat', downloadGb: 9.08 },
    { id: 'CodeQwen-7B-Chat', kind: 'chat', downloadGb: 7.71 },
    { id: 'Qwen2.5-Coder-0.5B-Instruct', kind: 'chat', downloadGb: 0.68 },
    { id: 'Qwen2.5-Coder-1.5B-Instruct', kind: 'chat', downloadGb: 1.89 },
    { id: 'Qwen2.5-Coder-7B-Instruct', kind: 'chat', downloadGb: 8.10 },
    { id: 'Qwen2.5-Coder-14B-Instruct', kind: 'chat', downloadGb: 15.70 },
    { id: 'Qwen2.5-Coder-32B-Instruct', kind: 'chat', downloadGb: 34.82 },
    { id: 'Qwen2-1.5B-Instruct', kind: 'chat', downloadGb: 1.65 },
    { id: 'Qwen3-0.6B', kind: 'chat', downloadGb: 0.64 },
    { id: 'Qwen3-1.7B', kind: 'chat', downloadGb: 1.83 },
    { id: 'Qwen3-4B', kind: 'chat', downloadGb: 4.28 },
    { id: 'Qwen3-8B', kind: 'chat', downloadGb: 8.71 },
    { id: 'Qwen3-14B', kind: 'chat', downloadGb: 15.70 },
    { id: 'Qwen3-32B', kind: 'chat', downloadGb: 34.82 },
    { id: 'Qwen3-30B-A3B', kind: 'chat', downloadGb: 32.48 },
    { id: 'Qwen3-235B-A22B', kind: 'chat', downloadGb: 249.94 },
    { id: 'Codestral-22B', kind: 'chat', downloadGb: 23.64 },
    { id: 'Yi-Coder-9B-Chat', kind: 'chat', downloadGb: 9.38 },
    { id: 'Nomic-Embed-Text', kind: 'embedding', downloadGb: 0.15 },
    { id: 'Jina-Embeddings-V2-Code', kind: 'embedding', downloadGb: 0.17 },
];

/** What each role is for, in NexTerm. */
export const TABBY_ROLE_NOTES: Record<TabbyModelKind | 'chat-source', string> = {
    completion: 'Code suggestions as you type, in an editor (VS Code, JetBrains) with the Tabby extension connected to this server. NexTerm itself doesn\'t use it, so a small one is fine.',
    'chat-source': 'Where the answers in AI Chat and the AI Assistant come from. A model of this server answers questions; for AI Chat\'s Agent mode (running commands for you), pick your own model server with a model that can call tools.',
    chat: 'Writes the answers in AI Chat and the AI Assistant: the model that matters most here. Larger ones answer better, but need more memory and reply more slowly.',
    embedding: 'Lets the server search code and documents you add on its web page, for answers with more context. The default is fine.',
};

/** "TabbyML/StarCoder-1B" and "starcoder-1b" are the catalog's StarCoder-1B. */
function catalogEntry(id: string): TabbyCatalogEntry | undefined {
    const value = String(id || '').trim().replace(/^TabbyML\//i, '').toLowerCase();
    return TABBY_MODEL_CATALOG.find(entry => entry.id.toLowerCase() === value);
}

export function tabbyModelDownloadGb(id: string): number | null {
    return catalogEntry(id)?.downloadGb ?? null;
}

/** "1.3 GB", "0.7 GB", "16 GB"; '' for a model the catalog doesn't know. */
export function formatGb(gb: number | null): string {
    if (gb === null || !Number.isFinite(gb) || gb <= 0) {
        return '';
    }
    if (gb < 0.1) {
        return '0.1 GB';
    }
    return gb < 10 ? `${gb.toFixed(1)} GB` : `${Math.round(gb)} GB`;
}

/**
 * Memory the server needs for a model while it runs: the model file, plus
 * room for the conversation (a chat model holds the most).
 */
export function tabbyModelMemoryGb(id: string, kind: TabbyModelKind): number | null {
    const size = tabbyModelDownloadGb(id);
    if (size === null) {
        return null;
    }
    return size + (kind === 'chat' ? 1 : kind === 'completion' ? 0.5 : 0.1);
}

export interface TabbyComputer {
    /** process.platform of the computer the server runs on. */
    platform: string;
    /** Its memory in GB (os.totalmem() / 2^30). */
    memoryGb: number;
}

/**
 * The model for a role that fits this computer. The app runs the server
 * on the Mac's graphics (Metal), where memory sets the limit, and on the
 * CPU elsewhere, where speed does: a 7B model replies several times more
 * slowly there than a 1.5B one, so the CPU pick stays small.
 */
export function recommendedTabbyModel(kind: TabbyModelKind, computer: TabbyComputer): string {
    if (kind === 'completion') {
        return 'StarCoder-1B';
    }
    if (kind === 'embedding') {
        return 'Nomic-Embed-Text';
    }
    const memory = computer.memoryGb;
    if (computer.platform === 'darwin') {
        if (memory >= 60) { return 'Qwen2.5-Coder-32B-Instruct'; }
        if (memory >= 30) { return 'Qwen2.5-Coder-14B-Instruct'; }
        if (memory >= 15) { return 'Qwen2.5-Coder-7B-Instruct'; }
    }
    return memory >= 7 ? 'Qwen2.5-Coder-1.5B-Instruct' : 'Qwen2.5-Coder-0.5B-Instruct';
}

/**
 * A dropdown entry: "★ Qwen2.5-Coder-7B-Instruct · 8.1 GB (installed)". The
 * star leads, so a narrow closed dropdown still shows it.
 */
export function tabbyModelOptionLabel(id: string, state: { installed: boolean; recommended: boolean }): string {
    const size = formatGb(tabbyModelDownloadGb(id));
    return `${state.recommended ? '★ ' : ''}${id}${size ? ` · ${size}` : ''}${state.installed ? ' (installed)' : ''}`;
}

/** Smallest first, so the list reads from fast and light to large and capable; unknown models last. */
export function sortTabbyModelsBySize(ids: string[]): string[] {
    return [...ids].sort((a, b) => {
        const sa = tabbyModelDownloadGb(a) ?? Infinity;
        const sb = tabbyModelDownloadGb(b) ?? Infinity;
        return sa !== sb ? sa - sb : a.localeCompare(b);
    });
}

export interface TabbyActiveModels {
    completion: string;
    chat: string;
    embedding: string;
}

/**
 * Memory the server needs for the picked models while it runs, in GB
 * (unknown models count as 0). Chat from another model server costs this
 * one nothing.
 */
export function tabbyServerMemoryGb(active: TabbyActiveModels, chatFromServer: boolean): number {
    const of = (id: string, kind: TabbyModelKind) => tabbyModelMemoryGb(id, kind) ?? 0;
    return of(active.completion, 'completion') + (chatFromServer ? 0 : of(active.chat, 'chat')) + of(active.embedding, 'embedding');
}

const ROLE_NAMES: Record<TabbyModelKind, string> = { completion: 'Completion', chat: 'Chat model', embedding: 'Embedding' };

/** The models given a role: picked on the page, or written in config.toml. */
export interface TabbyModelRoles {
    models: TabbyActiveModels;
    /** Chat is passed on to another model server: the chat model isn't used. */
    chatFromServer: boolean;
}

function roleOf(model: { id: string; vendor: string }, roles: TabbyModelRoles): TabbyModelKind | null {
    const names = [model.id, `${model.vendor}/${model.id}`].map(name => name.toLowerCase());
    for (const kind of ['completion', 'chat', 'embedding'] as TabbyModelKind[]) {
        if (kind === 'chat' && roles.chatFromServer) {
            continue;
        }
        if (names.includes(String(roles.models[kind] || '').trim().toLowerCase())) {
            return kind;
        }
    }
    return null;
}

/**
 * Why an installed model can't be removed now, or null. A model picked for
 * a role is what Start server runs, and one written in config.toml is what
 * the server runs until the config changes: either one would be downloaded
 * again the next time the server starts.
 */
export function tabbyModelRemovalBlocker(model: { id: string; vendor: string }, picked: TabbyModelRoles, saved: TabbyModelRoles | null): string | null {
    const pickedRole = roleOf(model, picked);
    if (pickedRole) {
        return `It's the ${ROLE_NAMES[pickedRole]} under Active server models. Pick another model there, Apply model config and Restart server, then remove it.`;
    }
    const savedRole = saved ? roleOf(model, saved) : null;
    if (savedRole) {
        return `The server is still set to use it as the ${ROLE_NAMES[savedRole]} (config.toml). Apply model config and Restart server, then remove it.`;
    }
    return null;
}

/**
 * The folder to delete for an installed model, <models>/<vendor>/<id>:
 * refuses names that would reach outside the models folder.
 */
export function tabbyModelFolderToRemove(modelsRoot: string, vendor: string, id: string, path: { join(...parts: string[]): string; resolve(...parts: string[]): string; sep: string }): string {
    const plain = (name: string) => !!name && name !== '.' && name !== '..' && !/[\\/]/.test(name);
    if (!plain(vendor) || !plain(id)) {
        throw new Error(`Not a model folder name: ${vendor}/${id}`);
    }
    const root = path.resolve(modelsRoot);
    const folder = path.resolve(path.join(root, vendor, id));
    if (!folder.startsWith(root + path.sep)) {
        throw new Error(`Not inside the models folder: ${folder}`);
    }
    return folder;
}
