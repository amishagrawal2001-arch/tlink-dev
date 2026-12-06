// Jest config for tlink-chatgpt's provider-layer unit tests.
//
// We only exercise pure logic under src/providers/ — the request
// shape each provider puts on the wire, the Anthropic streamed-vs-
// JSON path, and the shared /models filter. We do NOT instantiate
// the Angular component or load its template. `fetch` is stubbed in
// each test; `fetchPayload` is supplied through the deps bundle.
//
// Run: (from this directory) `yarn test` or `jest`.
// Uses a dedicated tsconfig.test.json so ts-jest picks up
// `@types/jest` from the plugin's own node_modules — the parent
// tsconfig's typeRoots only covers the repo-root @types, which
// doesn't see our test-only deps.
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/**/*.spec.ts'],
    // marked 17 ships ESM-only as its main entry; jest runs CJS, so use its
    // UMD build (the plugin's webpack config separately aliases the ESM one).
    moduleNameMapper: {
        '^marked$': '<rootDir>/node_modules/marked/lib/marked.umd.js',
        // Plugin code only uses tlink-core's pure helpers at run time in tests
        // (the shared price table); its package build needs Angular and isn't
        // installed in CI. Specs that need more mock 'tlink-core' themselves.
        '^tlink-core$': '<rootDir>/../tlink-core/src/aiPricing.ts',
    },
    transform: {
        '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
    },
}
