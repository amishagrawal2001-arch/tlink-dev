/**
 * Tabby's model choices in ~/.tabby/config.toml (the [model.*.local]
 * sections) and how a model id is classified. Pure text handling, moved out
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

    Object.keys(MODEL_SECTIONS).forEach(section => {
        const escaped = section.replace(/\./g, '\\.');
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

export function renderTabbyModelSections(models: TabbyModelConfigSelection): string {
    return [
        '[model.completion.local]',
        `model_id = "${escapeTomlString(models.completion)}"`,
        '',
        '[model.chat.local]',
        `model_id = "${escapeTomlString(models.chat)}"`,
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

/** Safe to put on a `tabby download --model …` command line. */
export function isValidTabbyModelId(modelId: string): boolean {
    return /^[A-Za-z0-9._/-]+$/.test(String(modelId || '').trim());
}
