import { expandHomeDir } from '../src/utils/home-path.utils'

describe('expandHomeDir', () => {
    const home = '/Users/someone'

    it('expands ~ and ~/ paths', () => {
        expect(expandHomeDir('~', home)).toBe('/Users/someone')
        expect(expandHomeDir('~/work/repo', home)).toBe('/Users/someone/work/repo')
        expect(expandHomeDir('~/', home)).toBe('/Users/someone/')
    })

    it('expands Windows-style ~\\ paths', () => {
        expect(expandHomeDir('~\\work', 'C:\\Users\\someone')).toBe('C:\\Users\\someone\\work')
    })

    it('does not double the separator when home ends with one', () => {
        expect(expandHomeDir('~/work', '/Users/someone/')).toBe('/Users/someone/work')
    })

    it('leaves other paths alone', () => {
        expect(expandHomeDir('/abs/path', home)).toBe('/abs/path')
        expect(expandHomeDir('relative/~/x', home)).toBe('relative/~/x')
        expect(expandHomeDir('~other/x', home)).toBe('~other/x')
        expect(expandHomeDir('', home)).toBe('')
    })

    it('leaves the path alone when the home directory is unknown', () => {
        expect(expandHomeDir('~/work', undefined)).toBe('~/work')
        expect(expandHomeDir('~/work', '')).toBe('~/work')
    })
})
