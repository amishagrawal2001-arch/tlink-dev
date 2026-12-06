// Unit tests for tlink-dashboards' pure logic (layout, import mapping).
// Run from this directory: `yarn test` or `npx jest`.
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/**/*.spec.ts'],
    moduleNameMapper: {
        // src/api re-exports telemetry types from tlink-core; nothing at runtime.
        '^tlink-core$': '<rootDir>/tests/stubs/tlink-core.ts',
    },
    transform: {
        // Its own tsconfig: the package's typeRoots only cover the repo-root @types.
        '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
    },
}
