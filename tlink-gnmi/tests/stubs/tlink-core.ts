// tlink-core stub for unit tests: src/api only imports its types; the
// service tests need these few runtime names.
export function isEncryptedSecret (value: unknown): boolean {
    return typeof value === 'string' && value.startsWith('encrypted:')
}
export class Logger {
    debug (..._args: unknown[]): void { /* quiet */ }
    info (..._args: unknown[]): void { /* quiet */ }
    warn (..._args: unknown[]): void { /* quiet */ }
    error (..._args: unknown[]): void { /* quiet */ }
}
export class LogService {
    create (_name: string): Logger { return new Logger() }
}
export class ProfilesService { }
export class ConfigService { }
// Path functions, which need nothing else.
export { parentPath, pathSegments, pathUnder } from '../../../tlink-core/src/telemetry/paths'
