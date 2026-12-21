/**
 * The environment for the commands the AI settings run (install, start and
 * stop the AI server, Docker, Ollama): the app's own, with the usual tool
 * folders added when its PATH lacks them.
 *
 * - macOS: an app opened from the Dock or Finder gets launchd's PATH
 *   (/usr/bin:/bin:/usr/sbin:/sbin), without Homebrew, so Install via NexTerm
 *   (Homebrew) failed with "brew: command not found".
 * - Windows: right after Install via NexTerm installs Docker Desktop, the app's
 *   PATH (read when it started) doesn't have docker yet.
 * - Linux: /usr/local/bin and /snap/bin, for a desktop session started
 *   without them.
 *
 * Added after the user's own folders, so theirs keep coming first.
 */

/** The folders added for `platform` (Node's process.platform), before checking that they exist. */
export function toolPathFolders(platform: string, env: Record<string, string | undefined>): string[] {
    if (platform === 'darwin') {
        return ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/Applications/Docker.app/Contents/Resources/bin'];
    }
    if (platform === 'win32') {
        const value = (name: string) => Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
        const programFiles = value('PROGRAMFILES') || 'C:\\Program Files';
        const localAppData = value('LOCALAPPDATA');
        return [
            `${programFiles}\\Docker\\Docker\\resources\\bin`,
            ...localAppData ? [`${localAppData}\\Programs\\Docker\\Docker\\resources\\bin`] : [],
        ];
    }
    return ['/usr/local/bin', '/snap/bin'];
}

/** `env` with toolPathFolders that exist and aren't on its PATH added to the end of it (Windows spells it Path). */
export function withToolPaths(
    env: Record<string, string | undefined>,
    platform: string,
    exists: (folder: string) => boolean,
): Record<string, string | undefined> {
    const windows = platform === 'win32';
    const key = Object.keys(env).find(name => windows ? name.toUpperCase() === 'PATH' : name === 'PATH') ?? 'PATH';
    const separator = windows ? ';' : ':';
    const current = String(env[key] ?? '').split(separator).filter(Boolean);
    const normal = (folder: string) => {
        const trimmed = folder.replace(windows ? /[\\/]+$/ : /\/+$/, '');
        return windows ? trimmed.toLowerCase() : trimmed;
    };
    const present = new Set(current.map(normal));
    const added = toolPathFolders(platform, env).filter(folder => !present.has(normal(folder)) && exists(folder));
    if (!added.length) {
        return env;
    }
    return { ...env, [key]: [...current, ...added].join(separator) };
}
