import { posix } from 'path'

/**
 * A file or folder name from the server that is safe to use as ONE name on
 * this computer, or null. The server chooses names: `..\..\Startup\x.bat`
 * is a legal name on its side but climbs out of the download folder on
 * Windows, where `\` separates folders.
 */
export function safeLocalName (name: string): string|null {
    if (!name || name === '.' || name === '..') {
        return null
    }
    // eslint-disable-next-line no-control-regex -- control characters are exactly what's refused
    if (/[/\\\x00-\x1f]/.test(name) || /^[a-zA-Z]:/.test(name)) {
        return null
    }
    return name
}

/**
 * The absolute remote path for what was typed or reported (a relative path
 * is taken from `current`), or null for `~`, which SFTP can't expand here.
 */
export function resolveRemotePath (current: string, input: string): string|null {
    const trimmed = input.trim()
    if (trimmed === '~' || trimmed.startsWith('~/')) {
        return null
    }
    return posix.resolve(current.startsWith('/') ? current : '/', trimmed)
}

/** The breadcrumb segments of an absolute remote path, top folder first. */
export function remotePathSegments (absolutePath: string): { name: string, path: string }[] {
    const segments: { name: string, path: string }[] = []
    let p = posix.resolve('/', absolutePath)
    while (p !== '/') {
        segments.unshift({ name: posix.basename(p), path: p })
        p = posix.dirname(p)
    }
    return segments
}
