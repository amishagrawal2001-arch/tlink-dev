// Unit tests for tlink-api-client (no Angular, no Electron).
// Run from this directory: `yarn test`. jest and ts-jest are tlink-core's:
// this package has no copy of its own.
const path = require('path')

const tsJest = require.resolve('ts-jest', { paths: [path.join(__dirname, '../tlink-core')] })

module.exports = {
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/**/*.spec.ts'],
    moduleNameMapper: {
        // The services and the tab are plain classes once their decorators do nothing.
        '^tlink-core$': '<rootDir>/tests/stubs/tlink-core.ts',
        '^electron$': '<rootDir>/tests/stubs/electron.ts',
        '^@angular/core$': '<rootDir>/tests/stubs/angular-core.ts',
        '^@ng-bootstrap/ng-bootstrap$': '<rootDir>/tests/stubs/ng-bootstrap.ts',
    },
    transform: {
        // Its own tsconfig: the package's typeRoots only cover the repo-root @types.
        '^.+\\.tsx?$': [tsJest, { tsconfig: '<rootDir>/tsconfig.test.json' }],
    },
}
