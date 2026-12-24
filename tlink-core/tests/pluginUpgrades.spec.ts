import { findUpgrades } from '../../tlink-plugin-manager/src/upgrades'

const pack = (packageName: string, version: string, isBuiltin = false): any => ({
    name: packageName.replace(/^(tlink|terminus|tabby)-/, ''), packageName, version, isBuiltin,
})

describe('plugin updates', () => {
    test('come from the same package', () => {
        const own = pack('tabby-foo', '1.3.0')
        expect(findUpgrades([pack('tabby-foo', '1.2.0')], [pack('tlink-foo', '99.0.0'), own])).toEqual({ foo: own })
    })

    test('a package with the same short name is not an update', () => {
        expect(findUpgrades([pack('tabby-foo', '1.2.0')], [pack('tlink-foo', '99.0.0'), pack('terminus-foo', '5.0.0')])).toEqual({ foo: null })
    })

    test('built-in plugins are never updated from npm', () => {
        expect(findUpgrades([pack('tlink-ssh', '2.1.40', true)], [pack('tlink-ssh', '99.0.0'), pack('tabby-ssh', '99.0.0')])).toEqual({})
    })

    test('the same or an older version is not an update', () => {
        expect(findUpgrades([pack('tabby-foo', '1.2.0')], [pack('tabby-foo', '1.2.0')])).toEqual({ foo: null })
        expect(findUpgrades([pack('tabby-foo', '1.2.0')], [pack('tabby-foo', '1.1.9')])).toEqual({ foo: null })
    })
})
