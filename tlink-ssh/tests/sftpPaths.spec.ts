import { remotePathSegments, resolveRemotePath, safeLocalName } from '../src/session/sftpPaths'

describe('safeLocalName', () => {
    it('keeps ordinary names', () => {
        expect(safeLocalName('report.pdf')).toBe('report.pdf')
        expect(safeLocalName('.bashrc')).toBe('.bashrc')
        expect(safeLocalName('a b (1).txt')).toBe('a b (1).txt')
    })

    it('refuses names that would leave the download folder or are not one name', () => {
        for (const name of ['', '.', '..', '..\\..\\Startup\\x.bat', 'a/b', 'a\\b', 'C:x', 'c:\\x', 'x\u0000y', 'line\nbreak']) {
            expect(safeLocalName(name)).toBeNull()
        }
    })
})

describe('resolveRemotePath', () => {
    it('keeps absolute paths and resolves relative ones from the current folder', () => {
        expect(resolveRemotePath('/home/u', '/etc')).toBe('/etc')
        expect(resolveRemotePath('/home/u', 'projects/../logs')).toBe('/home/u/logs')
        expect(resolveRemotePath('/home/u', 'foo')).toBe('/home/u/foo')
        expect(resolveRemotePath('not-absolute', 'foo')).toBe('/foo')
    })

    it('refuses ~, which it cannot expand', () => {
        expect(resolveRemotePath('/home/u', '~')).toBeNull()
        expect(resolveRemotePath('/home/u', '~/x')).toBeNull()
    })
})

describe('remotePathSegments', () => {
    it('lists the folders of an absolute path', () => {
        expect(remotePathSegments('/home/u/x')).toEqual([
            { name: 'home', path: '/home' },
            { name: 'u', path: '/home/u' },
            { name: 'x', path: '/home/u/x' },
        ])
        expect(remotePathSegments('/')).toEqual([])
    })

    it('ends for a relative path instead of looping (dirname("foo") is ".")', () => {
        expect(remotePathSegments('foo')).toEqual([{ name: 'foo', path: '/foo' }])
    })
})
