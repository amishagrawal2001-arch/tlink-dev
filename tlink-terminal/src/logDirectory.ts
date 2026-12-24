import * as fs from 'fs/promises'
import * as path from 'path'

export interface LogDirectory {
    path: string
    /** Whether it can be opened, or only shown in the folder it is in. */
    canOpen: boolean
}

/**
 * The directory a session says it is in, for its logs; null when there is no such
 * directory here. The name comes from the output, so from anything that prints:
 * what it leads to isn't opened blindly. A macOS app is a directory too, and
 * opening it starts it.
 */
export async function resolveLogDirectory (reported: string): Promise<LogDirectory|null> {
    try {
        const resolved = await fs.realpath(reported)
        if (!path.isAbsolute(reported) || !(await fs.stat(resolved)).isDirectory()) {
            return null
        }
        return { path: reported, canOpen: !path.extname(resolved) }
    } catch {
        return null
    }
}
