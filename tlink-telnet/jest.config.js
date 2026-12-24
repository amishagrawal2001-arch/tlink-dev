// Unit tests for tlink-telnet (no Angular, no Electron).
// Run from this directory: `yarn test`. jest and ts-jest are tlink-core's:
// this package has no copy of its own.
module.exports = {
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/**/*.spec.ts'],
    transform: {
        // Its own tsconfig: the package's typeRoots only cover the repo-root @types.
        '^.+\\.tsx?$': ['<rootDir>/../tlink-core/node_modules/ts-jest', { tsconfig: '<rootDir>/tsconfig.test.json' }],
    },
    moduleNameMapper: {
        '\\.(pug|scss)$': '<rootDir>/../tlink-terminal/tests/stubs/asset.ts',
        // The parts of these the tested files need, without the app around them.
        '^@angular/core$': '<rootDir>/../tlink-terminal/tests/stubs/angularCore.ts',
        '^tlink-core$': '<rootDir>/../tlink-terminal/tests/stubs/tlinkCore.ts',
        '^tlink-terminal$': '<rootDir>/../tlink-terminal/tests/stubs/tlinkTerminal.ts',
        '^tlink-ssh$': '<rootDir>/../tlink-terminal/tests/stubs/tlinkSSH.ts',
    },
}
