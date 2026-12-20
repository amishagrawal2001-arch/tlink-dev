import { toolPathFolders, withToolPaths } from '../src/utils/shell-env.utils'

describe('tool folders on PATH for the commands the AI settings run', () => {
    test('macOS opened from the Dock: Homebrew and Docker are added after launchd\'s PATH', () => {
        const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: '/Users/a' }
        const out = withToolPaths(env, 'darwin', () => true)
        expect(out.PATH).toBe('/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/Applications/Docker.app/Contents/Resources/bin')
        expect(out.HOME).toBe('/Users/a')
        expect(env.PATH).toBe('/usr/bin:/bin:/usr/sbin:/sbin')
    })

    test('only folders that exist, and not ones already there (a trailing slash counts as there)', () => {
        const env = { PATH: '/opt/homebrew/bin/:/usr/bin' }
        const out = withToolPaths(env, 'darwin', folder => folder !== '/usr/local/bin')
        expect(out.PATH).toBe('/opt/homebrew/bin/:/usr/bin:/opt/homebrew/sbin:/Applications/Docker.app/Contents/Resources/bin')
    })

    test('nothing to add: the same object', () => {
        const env = { PATH: '/usr/bin' }
        expect(withToolPaths(env, 'darwin', () => false)).toBe(env)
    })

    test('Windows: Docker Desktop\'s folder, in the PATH key as Windows spells it, compared without case', () => {
        const env = { Path: 'C:\\Windows\\system32', ProgramFiles: 'D:\\Programs', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }
        expect(toolPathFolders('win32', env)).toEqual([
            'D:\\Programs\\Docker\\Docker\\resources\\bin',
            'C:\\Users\\a\\AppData\\Local\\Programs\\Docker\\Docker\\resources\\bin',
        ])
        const out = withToolPaths(env, 'win32', folder => folder.startsWith('D:'))
        expect(out.Path).toBe('C:\\Windows\\system32;D:\\Programs\\Docker\\Docker\\resources\\bin')
        expect(out).not.toHaveProperty('PATH')
        const already = { Path: 'd:\\programs\\docker\\docker\\resources\\bin\;C:\\x', ProgramFiles: 'D:\\Programs' }
        expect(withToolPaths(already, 'win32', () => true)).toBe(already)
    })

    test('Linux: /usr/local/bin and /snap/bin; no PATH at all still works', () => {
        expect(withToolPaths({}, 'linux', () => true).PATH).toBe('/usr/local/bin:/snap/bin')
        expect(withToolPaths({ PATH: '/usr/bin:/usr/local/bin' }, 'linux', () => true).PATH).toBe('/usr/bin:/usr/local/bin:/snap/bin')
    })
})
