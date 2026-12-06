import { ipcMain, safeStorage } from 'electron'

function usable (): boolean {
    if (!safeStorage.isEncryptionAvailable()) {
        return false
    }
    return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'
}

function run (op: 'encrypt' | 'decrypt', value: string): string | null {
    try {
        if (typeof value !== 'string' || !usable()) {
            return null
        }
        if (op === 'encrypt') {
            return safeStorage.encryptString(value).toString('base64')
        }
        return safeStorage.decryptString(Buffer.from(value, 'base64'))
    } catch {
        return null
    }
}

/**
 * Encrypts API keys and tokens for the config files (tlink-core secrets.ts),
 * with the key in the OS keychain: macOS Keychain ("NexTerm Safe Storage"),
 * Windows DPAPI, Linux Secret Service / KWallet. Synchronous IPC, because
 * some renderer code reads and writes its files synchronously.
 *
 * Replies null when it can't: before the keychain is available, when the
 * user denies access, for data encrypted elsewhere, and on Linux without a
 * keyring, where Electron's fallback key is a constant and would only
 * pretend to protect anything (the value then stays as it is).
 */
export function registerSafeStorage (): void {
    ipcMain.on('app:safe-storage', (event, op: 'encrypt' | 'decrypt', value: string) => {
        event.returnValue = run(op, value)
    })
}
