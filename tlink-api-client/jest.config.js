// Unit tests for tlink-api-client (no Angular, no Electron).
// Run from this directory: `yarn test` or `npx jest`.
const path = require('path')

// ts-jest is installed for tlink-core, not here.
const tsJest = require.resolve('ts-jest', { paths: [__dirname, path.join(__dirname, '../tlink-core')] })

module.exports = {
    testEnvironment: 'node',
    testMatch: ['<rootDir>/tests/**/*.spec.ts'],
    moduleNameMapper: {
        // The services and the tab are plain classes once their decorators do nothing.
        '^tlink-core$': '<rootDir>/tests/stubs/tlink-core.ts',
        '^@angular/core$': '<rootDir>/tests/stubs/angular-core.ts',
        '^@ng-bootstrap/ng-bootstrap$': '<rootDir>/tests/stubs/ng-bootstrap.ts',
    },
    transform: {
        // Its own tsconfig: the package's typeRoots only cover the repo-root @types.
        '^.+\\.tsx?$': [tsJest, { tsconfig: '<rootDir>/tsconfig.test.json' }],
    },
}
