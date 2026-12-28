// Unit tests for tlink-ssh's pure logic and port-forward listeners
// (no Angular, no SSH server). Run from this directory: `yarn test`.
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/**/*.spec.ts'],
    transform: {
        // Its own tsconfig: the package's typeRoots only cover the repo-root @types.
        '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
    },
    moduleNameMapper: {
        // Component templates and styles
        '\\.(pug|scss|svg)$': '<rootDir>/../tlink-terminal/tests/stubs/asset.ts',
    },
}
