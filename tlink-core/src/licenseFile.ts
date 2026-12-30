import type { TlinkLicenseConfig } from '../../tlink-license-client/src/lib/tlink-license.config'
import type { PlatformService } from './api/platform'
import { sealedItemsPlace } from './sealedItems'

/**
 * On a Mac the license is kept in `license.json` next to the settings (see
 * SealedItems). Its items all have the same service name.
 */
export function licenseItemsPlace (
    platform: Pick<PlatformService, 'getConfigPath'|'encryptSecretData'|'decryptSecretData'>,
    os: string,
): TlinkLicenseConfig['keepItemsIn'] {
    return sealedItemsPlace(platform, os, { file: 'license.json', nameOf: (_service, account) => account })
}
