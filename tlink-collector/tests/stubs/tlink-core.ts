// tlink-core stub for unit tests: the few names that the sources and the broker need at runtime.
export { pathUnder } from '../../../tlink-core/src/telemetry/paths'
export { withoutCredentials } from '../../../tlink-core/src/telemetry/report'
export function isEncryptedSecret (value: unknown): boolean {
    return typeof value === 'string' && value.startsWith('encrypted:')
}
export class ProfilesService { }
export class ConfigService { }
