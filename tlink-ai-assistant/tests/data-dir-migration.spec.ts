import { isPlainDataFileName, migrateLegacyDataFiles, MigrationFs } from '../src/utils/data-dir-migration.utils';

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
