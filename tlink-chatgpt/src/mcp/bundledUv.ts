import * as fs from 'fs'
import * as path from 'path'

/**
 * The uv the app ships (scripts/fetch-uv.mjs puts uv and uvx in
 * extras/uv/<platform>/), for the ready-made MCP servers that run on Python.
 * Its folder goes at the END of a server's PATH: a uv the user installed is
 * found first, and the bundled one only fills in when there's none.
 */

export interface UvLookup {
    resourcesPath?: string
    cwd?: string
    platform?: string
    arch?: string
    exists?: (file: string) => boolean
}

/** The extras/uv folder for this computer; keep in step with PLATFORMS in scripts/fetch-uv.mjs. */
export function uvPlatformDir (platform: string = process.platform, arch: string = process.arch): string | null {
    if (platform === 'darwin') {
        return arch === 'arm64' ? 'mac-arm64' : 'mac-x64'
    }
    if (platform === 'win32') {
        return arch === 'arm64' ? 'windows-arm64' : 'windows-x64'
    }
    if (platform === 'linux') {
        if (arch === 'arm64') {
            return 'linux-arm64'
        }
        return arch === 'arm' ? 'linux-armv7' : 'linux-x64'
    }
    return null
}

function uvxName (platform: string): string {
    return platform === 'win32' ? 'uvx.exe' : 'uvx'
}

/**
 * Where to look: the installed app's resources, then the repository during
 * development (the app starts from the repository's top folder, or from app/).
 */
export function findBundledUvDir (lookup: UvLookup = {}): string | null {
    const platform = lookup.platform ?? process.platform
    const dir = uvPlatformDir(platform, lookup.arch ?? process.arch)
    if (!dir) {
        return null
    }
    const exists = lookup.exists ?? fs.existsSync
    const resourcesPath = lookup.resourcesPath ?? (process as { resourcesPath?: string }).resourcesPath
    const cwd = lookup.cwd ?? process.cwd()
    const candidates = [
        ...resourcesPath ? [path.join(resourcesPath, 'extras', 'uv', dir)] : [],
        path.join(cwd, 'extras', 'uv', dir),
        path.join(cwd, '..', 'extras', 'uv', dir),
    ]
    for (const candidate of candidates) {
        try {
            if (exists(path.join(candidate, uvxName(platform)))) {
                return candidate
            }
        } catch {
            // A folder we can't read: try the next.
        }
    }
    return null
}

const cache: { dir?: string | null } = {}

/** The bundled uv's folder, or null in a build without it (or a checkout that didn't run `yarn fetch:uv`). */
export function bundledUvDir (): string | null {
    if (cache.dir === undefined) {
        cache.dir = findBundledUvDir()
    }
    return cache.dir
}

/** `searchPath` with the bundled uv's folder added last (when there is one and it isn't there already). */
export function withBundledUv (searchPath: string, dir: string | null = bundledUvDir(), delimiter = path.delimiter): string {
    if (!dir) {
        return searchPath
    }
    const parts = searchPath.split(delimiter).filter(Boolean)
    return parts.includes(dir) ? searchPath : [...parts, dir].join(delimiter)
}

/** Whether a folder on `searchPath` has this program, without running it. */
export function pathHasProgram (searchPath: string, program: string, options: { exists?: (file: string) => boolean, delimiter?: string } = {}): boolean {
    const exists = options.exists ?? fs.existsSync
    const delimiter = options.delimiter ?? path.delimiter
    const names = delimiter === ';' ? [`${program}.exe`, `${program}.cmd`, program] : [program]
    return searchPath.split(delimiter).filter(Boolean).some(dir => names.some(name => {
        try {
            return exists(path.join(dir, name))
        } catch {
            return false
        }
    }))
}
