import { copySharedDataFiles, CopyFs, isPlainDataFileName, migrateLegacyDataFiles, MigrationFs, SHARED_COPY_MARKER } from '../src/utils/data-dir-migration.utils';

const join = (...parts: string[]) => parts.join('/');

function memoryFs(initial: Record<string, string>, opts: { renameFails?: boolean } = {}): MigrationFs & { files: Map<string, string> } {
    const files = new Map(Object.entries(initial));
    return {
        files,
        existsSync: p => files.has(p),
        readFileSync: p => {
            const value = files.get(p);
            if (value === undefined) { throw new Error(`ENOENT ${p}`); }
            return value;
        },
        renameSync: (from, to) => {
            if (opts.renameFails) { throw new Error('EXDEV'); }
            files.set(to, files.get(from)!);
            files.delete(from);
        },
        copyFileSync: (from, to) => { files.set(to, files.get(from)!); },
        unlinkSync: p => { files.delete(p); },
    };
}

const HOME = '/Users/me';
const DATA = '/Users/me/tlink/plugins/tlink-ai-assistant/data';

describe('migrateLegacyDataFiles', () => {
    it('moves the plugin files out of the home folder', () => {
        const config = JSON.stringify({ defaultProvider: 'openai', providers: { tabby: { baseURL: 'http://localhost:8080' } } });
        const sessions = JSON.stringify([{ sessionId: 's1', title: 'hi', messages: [] }]);
        const mcp = JSON.stringify([{ id: 'm1', name: 'x', transport: 'sse', url: 'http://localhost:9000' }]);
        const fs = memoryFs({ [`${HOME}/config.json`]: config, [`${HOME}/chat-sessions.json`]: sessions, [`${HOME}/mcp-servers.json`]: mcp });
        const result = migrateLegacyDataFiles(HOME, DATA, fs, join);
        expect(result.moved.sort()).toEqual(['chat-sessions.json', 'config.json', 'mcp-servers.json']);
        expect(fs.files.get(`${DATA}/config.json`)).toBe(config);
        expect(fs.files.has(`${HOME}/config.json`)).toBe(false);
    });

    it('leaves another app\'s config.json alone', () => {
        const other = JSON.stringify({ editor: 'vim', theme: 'dark' });
        const fs = memoryFs({ [`${HOME}/config.json`]: other });
        const result = migrateLegacyDataFiles(HOME, DATA, fs, join);
        expect(result.moved).toEqual([]);
        expect(result.skipped).toEqual([{ file: 'config.json', reason: 'does not look like AI Assistant data' }]);
        expect(fs.files.get(`${HOME}/config.json`)).toBe(other);
    });

    it('never overwrites data already in the data folder', () => {
        const fs = memoryFs({
            [`${HOME}/config.json`]: JSON.stringify({ providers: {} }),
            [`${DATA}/config.json`]: JSON.stringify({ providers: { newer: true } }),
        });
        const result = migrateLegacyDataFiles(HOME, DATA, fs, join);
        expect(result.moved).toEqual([]);
        expect(fs.files.get(`${DATA}/config.json`)).toContain('newer');
        expect(fs.files.has(`${HOME}/config.json`)).toBe(true);
    });

    it('skips unreadable files and ignores unrelated JSON', () => {
        const fs = memoryFs({ [`${HOME}/memories.json`]: '{not json', [`${HOME}/.claude.json`]: '{}', [`${HOME}/package.json`]: '{}' });
        const result = migrateLegacyDataFiles(HOME, DATA, fs, join);
        expect(result.skipped).toEqual([{ file: 'memories.json', reason: 'not valid JSON' }]);
        expect(fs.files.has(`${HOME}/.claude.json`)).toBe(true);
        expect(fs.files.has(`${HOME}/package.json`)).toBe(true);
    });

    it('copies then removes when a rename across volumes fails', () => {
        const fs = memoryFs({ [`${HOME}/auto-compact.json`]: 'true' }, { renameFails: true });
        expect(migrateLegacyDataFiles(HOME, DATA, fs, join).moved).toEqual(['auto-compact.json']);
        expect(fs.files.get(`${DATA}/auto-compact.json`)).toBe('true');
        expect(fs.files.has(`${HOME}/auto-compact.json`)).toBe(false);
    });

    it('keeps going when one file can\'t be moved (e.g. locked), reporting it', () => {
        const fs = memoryFs({
            [`${HOME}/auto-compact.json`]: 'true',
            [`${HOME}/config.json`]: JSON.stringify({ providers: {} }),
        });
        const rename = fs.renameSync
        fs.renameSync = (from, to) => {
            if (from.endsWith('auto-compact.json')) { throw new Error('EBUSY') }
            rename(from, to)
        }
        fs.copyFileSync = (from, to) => {
            if (from.endsWith('auto-compact.json')) { throw new Error('EBUSY: resource busy or locked') }
            fs.files.set(to, fs.files.get(from)!)
        }
        const result = migrateLegacyDataFiles(HOME, DATA, fs, join)
        expect(result.moved).toEqual(['config.json'])
        expect(result.skipped).toEqual([{ file: 'auto-compact.json', reason: 'could not be moved (EBUSY: resource busy or locked)' }])
        expect(fs.files.has(`${HOME}/auto-compact.json`)).toBe(true)
    });

    it('counts a copied file as moved even if the original can\'t be deleted', () => {
        const fs = memoryFs({ [`${HOME}/auto-compact.json`]: 'true' }, { renameFails: true });
        fs.unlinkSync = () => { throw new Error('EPERM') }
        expect(migrateLegacyDataFiles(HOME, DATA, fs, join).moved).toEqual(['auto-compact.json']);
        expect(fs.files.get(`${DATA}/auto-compact.json`)).toBe('true');
    });

    it('does nothing when the legacy and data folders are the same', () => {
        const fs = memoryFs({ [`${DATA}/config.json`]: JSON.stringify({ providers: {} }) });
        expect(migrateLegacyDataFiles(DATA, DATA, fs, join)).toEqual({ moved: [], skipped: [] });
    });
});

describe('isPlainDataFileName (import keys)', () => {
    it('accepts the plugin\'s own file names', () => {
        for (const key of ['config', 'chat-sessions', 'auto-compact', 'memories', 'checkpoints_v2']) {
            expect(isPlainDataFileName(key)).toBe(true);
        }
    });

    it('rejects paths, parent references and hidden names', () => {
        for (const key of ['../../../../.claude', '..', 'a/b', 'a\\b', '.hidden', '', 'x..y', '/etc/passwd', 'C:\\x']) {
            expect(isPlainDataFileName(key)).toBe(false);
        }
    });
});

describe('copySharedDataFiles (one data folder per app)', () => {
    const SHARED = '/Users/me/tlink/plugins/tlink-ai-assistant/data';
    const DEV = '/Users/me/Library/Application Support/NexTerm-dev/ai-assistant';
    const PROD = '/Users/me/Library/Application Support/NexTerm/ai-assistant';

    function folderFs(initial: Record<string, string>, opts: { failCopy?: string } = {}): CopyFs & { files: Map<string, string> } {
        const files = new Map(Object.entries(initial));
        const isDir = (p: string) => [...files.keys()].some(k => k.startsWith(`${p}/`));
        return {
            files,
            existsSync: p => files.has(p) || isDir(p),
            readdirSync: dir => [...new Set([...files.keys()]
                .filter(k => k.startsWith(`${dir}/`))
                .map(k => k.slice(dir.length + 1).split('/')[0]))],
            statSync: p => ({ isFile: () => files.has(p) }),
            copyFileSync: (from, to) => {
                if (opts.failCopy && from.endsWith(opts.failCopy)) { throw new Error('EACCES'); }
                files.set(to, files.get(from)!);
            },
            writeFileSync: (p, data) => { files.set(p, data); },
        };
    }

    it('copies the shared files into this app\'s folder, leaving them for the other app', () => {
        const fs = folderFs({ [`${SHARED}/config.json`]: '{"providers":{}}', [`${SHARED}/chat-sessions.json`]: '[]' });

        const dev = copySharedDataFiles(SHARED, DEV, fs, join);
        const prod = copySharedDataFiles(SHARED, PROD, fs, join);

        expect(dev.moved.sort()).toEqual(['chat-sessions.json', 'config.json']);
        expect(prod.moved.sort()).toEqual(['chat-sessions.json', 'config.json']);
        expect(fs.files.get(`${DEV}/config.json`)).toBe('{"providers":{}}');
        expect(fs.files.has(`${SHARED}/config.json`)).toBe(true);
    });

    it('keeps what this app already has, and runs only once', () => {
        const fs = folderFs({ [`${SHARED}/config.json`]: 'shared', [`${DEV}/config.json`]: 'mine' });

        const first = copySharedDataFiles(SHARED, DEV, fs, join);
        expect(first.skipped).toEqual([{ file: 'config.json', reason: 'this app already has this file' }]);
        expect(fs.files.get(`${DEV}/config.json`)).toBe('mine');
        expect(fs.files.has(`${DEV}/${SHARED_COPY_MARKER}`)).toBe(true);

        // Deleted by the user afterwards: not brought back.
        fs.files.delete(`${DEV}/config.json`);
        expect(copySharedDataFiles(SHARED, DEV, fs, join).moved).toEqual([]);
        expect(fs.files.has(`${DEV}/config.json`)).toBe(false);
    });

    it('skips folders and hidden files', () => {
        const fs = folderFs({ [`${SHARED}/logs/today.json`]: '[]', [`${SHARED}/.DS_Store`]: 'x', [`${SHARED}/memories.json`]: '{}' });
        expect(copySharedDataFiles(SHARED, DEV, fs, join).moved).toEqual(['memories.json']);
    });

    it('tries again next start when a file could not be copied', () => {
        const fs = folderFs({ [`${SHARED}/config.json`]: '{}', [`${SHARED}/memories.json`]: '{}' }, { failCopy: 'memories.json' });
        const result = copySharedDataFiles(SHARED, DEV, fs, join);
        expect(result.done).toBe(false);
        expect(result.moved).toEqual(['config.json']);
        expect(fs.files.has(`${DEV}/${SHARED_COPY_MARKER}`)).toBe(false);
    });

    it('does nothing without a shared folder (just marks it done), or when the folders are the same', () => {
        const fs = folderFs({});
        expect(copySharedDataFiles(SHARED, DEV, fs, join)).toEqual({ moved: [], skipped: [], done: true });
        expect(copySharedDataFiles(SHARED, SHARED, folderFs({ [`${SHARED}/config.json`]: '{}' }), join).moved).toEqual([]);
    });
});
