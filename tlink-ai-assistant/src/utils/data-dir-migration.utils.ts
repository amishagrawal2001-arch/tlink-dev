/**
 * Moves the AI Assistant's data files out of the legacy location.
 *
 * FileStorageService used to read and write directly in the home folder
 * (%APPDATA% on Windows) instead of its plugin data folder, so files like
 * ~/config.json and ~/chat-sessions.json sat next to the user's own files,
 * and "Clear all data" / export walked every .json file there. This moves
 * the plugin's own files into the data folder, once.
 *
 * A file is moved only when its name is one this plugin writes, its
 * content has the shape this plugin writes (a generic name like
 * config.json may belong to another app), and the data folder doesn't
 * already have that file (newer data is never overwritten).
 */

export interface MigrationFs {
    existsSync: (path: string) => boolean;
    readFileSync: (path: string, encoding: 'utf-8') => string;
    renameSync: (from: string, to: string) => void;
    copyFileSync: (from: string, to: string) => void;
    unlinkSync: (path: string) => void;
}

export interface MigrationResult {
    moved: string[];
    skipped: { file: string; reason: string }[];
}

function isObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isListOf(value: unknown, test: (item: Record<string, unknown>) => boolean): boolean {
    return Array.isArray(value) && value.every(item => isObject(item) && test(item));
}

/** Each data file this plugin writes, and a check that a file is really ours. */
export const PLUGIN_DATA_FILES: { [name: string]: (data: unknown) => boolean } = {
    'config': data => isObject(data) && ('providers' in data || 'defaultProvider' in data),
    'context-config': data => isObject(data),
    'auto-compact': data => typeof data === 'boolean',
    'memories': data => isObject(data) && ('shortTerm' in data || 'midTerm' in data || 'longTerm' in data),
    'chat-sessions': data => isListOf(data, item => 'sessionId' in item),
    'checkpoints': data => isListOf(data, item => 'sessionId' in item && 'messages' in item),
    'password': data => isObject(data) && typeof data.hash === 'string',
    'password-state': data => isObject(data) && 'attempts' in data,
    'consents': data => isListOf(data, item => 'commandHash' in item),
    // Written by earlier versions of the plugin (MCP server list).
    'mcp-servers': data => isListOf(data, item => 'transport' in item || 'url' in item || 'command' in item),
};

export function migrateLegacyDataFiles(
    legacyDir: string,
    dataDir: string,
    fs: MigrationFs,
    join: (...parts: string[]) => string,
): MigrationResult {
    const result: MigrationResult = { moved: [], skipped: [] };
    if (!legacyDir || legacyDir === dataDir) {
        return result;
    }
    for (const [name, looksLikeOurs] of Object.entries(PLUGIN_DATA_FILES)) {
        const file = `${name}.json`;
        const from = join(legacyDir, file);
        const to = join(dataDir, file);
        if (!fs.existsSync(from)) {
            continue;
        }
        if (fs.existsSync(to)) {
            result.skipped.push({ file, reason: 'the data folder already has this file' });
            continue;
        }
        let data: unknown;
        try {
            data = JSON.parse(fs.readFileSync(from, 'utf-8'));
        } catch {
            result.skipped.push({ file, reason: 'not valid JSON' });
            continue;
        }
        if (!looksLikeOurs(data)) {
            result.skipped.push({ file, reason: 'does not look like AI Assistant data' });
            continue;
        }
        // One file failing (locked by antivirus, permissions) must not stop
        // the others: each is moved, or skipped with the reason, on its own.
        try {
            fs.renameSync(from, to);
        } catch {
            // Different volume (or a rename the OS refused): copy instead.
            try {
                fs.copyFileSync(from, to);
            } catch (error) {
                result.skipped.push({ file, reason: `could not be moved (${error instanceof Error ? error.message : String(error)})` });
                continue;
            }
            try {
                fs.unlinkSync(from);
            } catch {
                // Copied; the original stays behind and is skipped next time
                // (the data folder already has it). Nothing is lost.
            }
        }
        result.moved.push(file);
    }
    return result;
}

/** A data file name from an import: a plain name, never a path or a hidden/relative one. */
export function isPlainDataFileName(key: string): boolean {
    return /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(key) && !key.includes('..');
}
