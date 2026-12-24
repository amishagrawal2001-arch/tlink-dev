import { promises as fs } from 'fs'
import * as path from 'path'

/** `leaf1.log`, `leaf1-2.log`, `leaf1-3.log`... */
export function numberedPath (filePath: string, number: number): string {
    if (number === 1) {
        return filePath
    }
    const { dir, name, ext } = path.parse(filePath)
    return path.join(dir, `${name}-${number}${ext}`)
}

/** Creates a file for writing. When the name is taken (two tabs in the same second), it gets a number. */
export async function openNewFile (filePath: string): Promise<{ file: fs.FileHandle, filePath: string }> {
    for (let number = 1; ; number++) {
        const candidate = numberedPath(filePath, number)
        try {
            return { file: await fs.open(candidate, 'wx'), filePath: candidate }
        } catch (error) {
            if (error.code !== 'EEXIST') {
                throw error
            }
        }
    }
}
