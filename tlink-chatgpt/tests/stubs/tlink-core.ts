// Type stand-in for 'tlink-core' in the unit tests (tsconfig.test.json maps
// the module here). The tests never load tlink-core's Angular build: those
// that reach it mock it at runtime (jest.mock, as in mcpService.spec.ts).
// ts-jest still type-checks the import, and without this mapping it found
// tlink-core's untyped dist build locally and nothing in CI (TS2307).
// Add names here when more of src/ that imports tlink-core gets tested.
export class ConfigService {
    store: any
    save (): void { }
}
