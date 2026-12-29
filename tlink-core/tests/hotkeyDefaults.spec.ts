import { existsSync, readdirSync, readFileSync } from 'fs'
import * as path from 'path'

// A shortcut without a default (at least []) works until NexTerm restarts, and is gone then:
// the settings only read what has a default.
const root = path.join(__dirname, '../..')
const read = (...file: string[]) => existsSync(path.join(root, ...file)) ? readFileSync(path.join(root, ...file), 'utf8') : ''
const plugins = readdirSync(root).filter(name => name.startsWith('tlink-') && read(name, 'src/hotkeys.ts'))
const cases = plugins.flatMap(plugin => ['macos', 'windows', 'linux'].map(system => [plugin, system]))

describe('every shortcut can be set and stays set', () => {
    test('the plugins with shortcuts are found', () => {
        expect(plugins).toEqual(expect.arrayContaining(['tlink-core', 'tlink-ssh', 'tlink-telnet', 'tlink-serial', 'tlink-terminal']))
    })

    test.each(cases)('%s on %s', (plugin, system) => {
        const ids = [...read(plugin, 'src/hotkeys.ts').matchAll(/\bid: '([^']+)'/g)].map(m => m[1])
        const settings = [read(plugin, 'src/config.ts'), read('tlink-core/src/configDefaults.yaml'), read(`tlink-core/src/configDefaults.${system}.yaml`)].join('\n')
        // 'api-client.send' is `send` in the group 'api-client'
        const missing = ids.filter(id => id.split('.').some(part => !new RegExp(`^\\s*'?${part}'?:`, 'm').test(settings)))
        expect(ids.length).toBeGreaterThan(0)
        expect(missing).toEqual([])
    })
})
