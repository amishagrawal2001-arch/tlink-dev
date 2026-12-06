// Stand-in for 'tlink-core' in the unit tests, for both type-checking
// (tsconfig.test.json "paths") and run time (jest.config.js moduleNameMapper).
// tlink-core's package build needs Angular and isn't installed in CI, so the
// tests use its pure helpers straight from source, plus empty classes for
// the Angular services src/ only uses as types. Specs that need more mock
// 'tlink-core' themselves (jest.mock, as in mcpService.spec.ts).
export * from '../../../tlink-core/src/aiPricing'
export * from '../../../tlink-core/src/secrets'

export class ConfigService {
    store: any
    save (): void { }
}

export class PlatformService {
    async showMessageBox (_options: any): Promise<{ response: number }> {
        return { response: 0 }
    }
}
