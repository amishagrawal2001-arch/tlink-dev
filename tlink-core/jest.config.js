// Unit tests for tlink-core's pure logic (no Angular, no Electron).
// Run from this directory: `yarn test` or `npx jest`.
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/**/*.spec.ts'],
    moduleNameMapper: {
        // The Electron plugin's updater imports it by name.
        '^tlink-core$': '<rootDir>/tests/stubs/tlink-core.ts',
    },
    transform: {
        // Its own tsconfig: the package's typeRoots only cover the repo-root @types.
        '^.+\\.tsx?$': ['ts-jest', {
            tsconfig: '<rootDir>/tsconfig.test.json',
            // Checked with its own package, which has the real tlink-core.
            diagnostics: { exclude: ['**/tlink-electron/**'] },
        }],
    },
}
