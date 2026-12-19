import { ipcMain, safeStorage } from 'electron'

async function usable (): Promise<boolean> {
    if (!await safeStorage.isAsyncEncryptionAvailable()) {
        return false
    }
    return process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'
}

async function run (op: 'encrypt' | 'decrypt', value: string): Promise<string | null> {
    try {
        if (typeof value !== 'string' || !await usable()) {
            return null
        }
        if (op === 'encrypt') {
            return (await safeStorage.encryptStringAsync(value)).toString('base64')
        }
        // Also reads what the synchronous API (Electron 38) wrote.
        return (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result
    } catch {
        return null
    }
}

/**
 * Encrypts API keys and tokens for the config files (tlink-core secrets.ts),
 * with the key in the OS keychain: macOS Keychain ("NexTerm Safe Storage"),
 * Windows DPAPI, Linux Secret Service / KWallet. Synchronous IPC, because
 * some renderer code reads and writes its files synchronously; the reply
 * comes once the async safeStorage call (Electron 45) has finished.
 *
 * Replies null when it can't: before the keychain is available, when the
 * user denies access, for data encrypted elsewhere, and on Linux without a
 * keyring, where Electron's fallback key is a constant and would only
 * pretend to protect anything (the value then stays as it is).
 */
export function registerSafeStorage (): void {
    ipcMain.on('app:safe-storage', (event, op: 'encrypt' | 'decrypt', value: string) => {
        void run(op, value).then(result => {
            event.returnValue = result
        })
    })
}
