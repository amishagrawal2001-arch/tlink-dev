import * as path from 'path'
import type { TlinkLicenseConfig } from '../../tlink-license-client/src/lib/tlink-license.config'
import type { PlatformService } from './api/platform'

/**
 * On a Mac the license is kept in a file next to the settings, encrypted with
 * the key that protects the saved passwords, so macOS asks one question after
 * an update. Windows and Linux don't ask, and keep it in their own store.
 */
export function licenseSealedItems (
    platform: Pick<PlatformService, 'getConfigPath'|'encryptSecretData'|'decryptSecretData'>,
    os: string,
): TlinkLicenseConfig['sealedItems'] {
    const config = platform.getConfigPath()
    if (os !== 'darwin' || !config) {
        return null
    }
    return {
        file: path.join(path.dirname(config), 'license.json'),
        cipher: {
            encrypt: plain => platform.encryptSecretData(plain),
            decrypt: data => platform.decryptSecretData(data),
        },
    }
}
