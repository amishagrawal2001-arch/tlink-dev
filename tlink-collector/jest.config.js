// Unit tests for tlink-collector's pure logic (InfluxDB line protocol and its listener).
// Run from this directory: `yarn test` or `npx jest`.
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/**/*.spec.ts'],
    moduleNameMapper: {
        // src/api imports a profile type from tlink-core; nothing at runtime.
        '^tlink-core$': '<rootDir>/tests/stubs/tlink-core.ts',
    },
    transform: {
        // Its own tsconfig: the package's typeRoots only cover the repo-root @types.
        '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
    },
}
