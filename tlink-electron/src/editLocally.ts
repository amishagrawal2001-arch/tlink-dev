// Pure helpers for SFTP "Edit locally" (no Angular, no Electron). This package has no jest
// setup, so they are kept free of dependencies to make them easy to test later.
import * as path from 'path'

/**
 * A local file name for a name the server sent: no path separators, NUL or control
 * characters, nothing Windows would reinterpret, and never `.` or `..`.
 */
export function safeLocalFileName (name: string): string {
    const cleaned = name
        .replace(/[/\\\x00-\x1f\x7f-\x9f]/g, '')
        // `:` would write an NTFS alternate data stream; the rest are invalid on Windows
        .replace(/[<>:"|?*]/g, '')
        // Windows drops trailing dots and spaces, so `run.bat.` would still open as a .bat
        .replace(/[. ]+$/, '')
    if (!cleaned || cleaned === '.' || cleaned === '..') {
        return 'file'
    }
    // Reserved device names (CON, NUL, COM1…) don't name a file on Windows
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(cleaned)) {
        return '_' + cleaned
    }
    return cleaned
}

// What Windows runs (rather than opens) when a file of this type is opened with its default action
const WINDOWS_RUNNABLE_EXTENSIONS = new Set([
    '.bat', '.cmd', '.com', '.exe', '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh',
    '.hta', '.msi', '.msp', '.scr', '.lnk', '.reg', '.jar', '.cpl', '.pif', '.msc', '.application',
    '.gadget', '.py', '.pyw', '.url', '.appref-ms', '.chm', '.vb', '.ws', '.scf',
])

const LINUX_RUNNABLE_EXTENSIONS = new Set(['.desktop', '.sh', '.run', '.appimage', '.bin', '.jar'])

export interface EditOpenerOptions {
    platform: typeof process.platform
    fileName: string
    /** The server reported an execute bit. */
    executable: boolean
}

/**
 * How to open a downloaded file for editing. The OS default action can run scripts and
 * programs, so it is only used where it opens a viewer or editor.
 * - textEditor: macOS `open -t` (the default text editor)
 * - notepad: Windows, for types whose default action runs them
 * - refuse: Linux, for types that may run; the user should download the file instead
 * - default: the OS default action
 */
export function chooseEditOpener (options: EditOpenerOptions): 'textEditor'|'notepad'|'refuse'|'default' {
    const extension = path.extname(options.fileName).toLowerCase()
    if (options.platform === 'darwin') {
        return 'textEditor'
    }
    if (options.platform === 'win32') {
        return WINDOWS_RUNNABLE_EXTENSIONS.has(extension) ? 'notepad' : 'default'
    }
    if (options.executable || LINUX_RUNNABLE_EXTENSIONS.has(extension)) {
        return 'refuse'
    }
    return 'default'
}
