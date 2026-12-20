/**
 * Where the AI server (Tabby) on this computer keeps its models, config.toml
 * and accounts: ~/.tlinkAI. Tabby's own default is ~/.tabby, so the app runs
 * it with TABBY_ROOT set to this folder, and once moves an existing ~/.tabby
 * here, leaving ~/.tabby as a link to it: a Tabby started without TABBY_ROOT
 * (the Homebrew service, a terminal) then uses the same models and accounts.
 */

export const TLINK_AI_FOLDER = '.tlinkAI';
export const LEGACY_TABBY_FOLDER = '.tabby';

/** The parts of Node's fs these helpers use (tests pass the real one on a temporary home). */
export interface TlinkAiFolderFs {
    existsSync(path: string): boolean;
    lstatSync(path: string): { isDirectory(): boolean; isSymbolicLink(): boolean };
    readdirSync(path: string): string[];
    mkdirSync(path: string, options: { recursive: true }): unknown;
    rmdirSync(path: string): void;
    renameSync(from: string, to: string): void;
    symlinkSync(target: string, path: string, type?: 'dir' | 'file' | 'junction'): void;
}

export interface TlinkAiFolderPath {
    join(...parts: string[]): string;
}

export type TabbyFolderSettle =
    /** ~/.tabby was moved to ~/.tlinkAI. `linked`: ~/.tabby now links to it. */
    | { result: 'moved'; linked: boolean }
    /** Nothing to move: ~/.tlinkAI is in use (and ~/.tabby links to it, where a link could be made). */
    | { result: 'ready' }
    /** A real ~/.tabby next to a ~/.tlinkAI that has files: both left as they are; ~/.tlinkAI is used. */
    | { result: 'both' }
    /** ~/.tabby couldn't be moved (on Windows, while the server holds its files): it stays in use. */
    | { result: 'failed'; error: string };

function lstat(fs: TlinkAiFolderFs, path: string): { isDirectory(): boolean; isSymbolicLink(): boolean } | null {
    try {
        return fs.lstatSync(path);
    } catch {
        return null;
    }
}

function isRealFolder(fs: TlinkAiFolderFs, path: string): boolean {
    const stat = lstat(fs, path);
    return !!stat && stat.isDirectory() && !stat.isSymbolicLink();
}

function isEmptyFolder(fs: TlinkAiFolderFs, path: string): boolean {
    try {
        return isRealFolder(fs, path) && fs.readdirSync(path).length === 0;
    } catch {
        return false;
    }
}

/** Link ~/.tabby to ~/.tlinkAI (a junction on Windows, which needs no admin rights). */
function link(fs: TlinkAiFolderFs, root: string, legacy: string, platform: string): boolean {
    try {
        fs.symlinkSync(root, legacy, platform === 'win32' ? 'junction' : 'dir');
        return true;
    } catch {
        return false;
    }
}

/**
 * The folder the AI server uses now: ~/.tlinkAI, or a real ~/.tabby that
 * hasn't been moved yet (settleTabbyFolder failed, or hasn't run).
 */
export function tabbyDataFolder(home: string, fs: TlinkAiFolderFs, path: TlinkAiFolderPath): string {
    const root = path.join(home, TLINK_AI_FOLDER);
    const legacy = path.join(home, LEGACY_TABBY_FOLDER);
    if (fs.existsSync(root) || !isRealFolder(fs, legacy)) {
        return root;
    }
    return legacy;
}

/** How the page names a data folder: ~/.tlinkAI or ~/.tabby. */
export function tabbyDataFolderLabel(folder: string): string {
    return /[\\/]\.tabby$/.test(folder) ? `~/${LEGACY_TABBY_FOLDER}` : `~/${TLINK_AI_FOLDER}`;
}

/**
 * Before the app runs the AI server: move a real ~/.tabby to ~/.tlinkAI
 * (an empty ~/.tlinkAI doesn't count) and link ~/.tabby to it; with no
 * ~/.tabby, create ~/.tlinkAI and the link. Never merges two folders that
 * both have files, and never throws.
 */
export function settleTabbyFolder(home: string, fs: TlinkAiFolderFs, path: TlinkAiFolderPath, platform: string): TabbyFolderSettle {
    const root = path.join(home, TLINK_AI_FOLDER);
    const legacy = path.join(home, LEGACY_TABBY_FOLDER);
    const legacyStat = lstat(fs, legacy);

    if (legacyStat?.isDirectory() && !legacyStat.isSymbolicLink()) {
        if (fs.existsSync(root)) {
            if (!isEmptyFolder(fs, root)) {
                return { result: 'both' };
            }
            try {
                fs.rmdirSync(root);
            } catch {
                return { result: 'both' };
            }
        }
        try {
            fs.renameSync(legacy, root);
        } catch (error) {
            return { result: 'failed', error: error instanceof Error ? error.message : String(error) };
        }
        return { result: 'moved', linked: link(fs, root, legacy, platform) };
    }

    try {
        fs.mkdirSync(root, { recursive: true });
    } catch (error) {
        return { result: 'failed', error: error instanceof Error ? error.message : String(error) };
    }
    if (!legacyStat) {
        link(fs, root, legacy, platform);
    }
    return { result: 'ready' };
}
