// Stand-in for 'tlink-core' in the unit tests, for both type-checking (the
// ts-jest tsconfig "paths" in jest.config.js) and run time (moduleNameMapper).
// tlink-core's package build needs Angular and isn't installed in CI, so the
// tests use its pure helpers straight from source.
export * from '../../../tlink-core/src/aiPricing'
export * from '../../../tlink-core/src/secrets'
