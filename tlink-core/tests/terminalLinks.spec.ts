import { findLinks, isWebAddress, printedLineAt } from '../../tlink-linkifier/src/terminalLinks'

jest.mock('ngx-toastr', () => ({ ToastrService: class {} }), { virtual: true })
jest.mock('tlink-terminal', () => ({}), { virtual: true })
jest.mock('tlink-core', () => ({}), { virtual: true })
jest.mock('@angular/core', () => ({ Injectable: () => () => null }), { virtual: true })
jest.mock('untildify', () => (p: string) => p, { virtual: true })
// eslint-disable-next-line import/first
import { IPHandler, UnixFileHandler, URLHandler, WindowsFileHandler } from '../../tlink-linkifier/src/handlers'

const opener = { opened: [] as string[], open (uri: string) { this.opened.push(uri) } }
const url = new URLHandler(opener as any)
const ip = new IPHandler(opener as any)
const unix = new UnixFileHandler({} as any, opener as any)
const windows = new WindowsFileHandler({} as any, opener as any)

/** Rows of a screen; '+' in front of one marks it as the continuation of the row before. */
function screen (width: number, ...rows: string[]): any {
    const lines = rows.map(row => {
        const isWrapped = row.startsWith('+')
        const cells: { chars: string, width: number }[] = []
        for (const char of isWrapped ? row.slice(1) : row) {
            const wide = /[\u3000-\u9fff]/.test(char)
            cells.push({ chars: char, width: wide ? 2 : 1 }, ...wide ? [{ chars: '', width: 0 }] : [])
        }
        while (cells.length < width) {
            cells.push({ chars: '', width: 1 })
        }
        return { isWrapped, length: width, getCell: (x: number) => cells[x] && { getChars: () => cells[x].chars, getWidth: () => cells[x].width } }
    })
    return { getLine: (y: number) => lines[y] }
}

const linksIn = (text: string, handlers: any[] = [url, ip, unix]) =>
    findLinks(printedLineAt(screen(text.length + 5, text), 0), handlers).map(x => x.text)

describe('links in terminal output', () => {
    test('web addresses, with and without a scheme', () => {
        expect(linksIn('see https://example.com:8443/a?b=1 or www.example.com/x')).toEqual(['https://example.com:8443/a?b=1', 'www.example.com/x'])
        expect(isWebAddress('inet:192.0.2.1')).toBe(false)
    })

    test('IP addresses, with a port', () => {
        expect(linksIn('neighbor 192.0.2.1 up, 192.0.2.200:8443 down, addr:192.0.2.3')).toEqual(['192.0.2.1', '192.0.2.200:8443', '192.0.2.3'])
    })

    test('not prefixes, versions, prompts or interface names', () => {
        expect(linksIn('192.0.2.0/24 192.0.2.12/31 1.2.3.4.5 300.1.1.1 v1.2.3.4 admin@lab-spine-1> xe-0/0/0 et-0/0/1:0')).toEqual([])
    })

    test('an address inside a link belongs to that link', () => {
        expect(linksIn('http://192.0.2.1/etc/hosts')).toEqual(['http://192.0.2.1/etc/hosts'])
    })

    test('paths, without the full stop after them', () => {
        expect(linksIn('open /etc/hosts. or ~/notes.txt, not host:/etc/hosts or a/b')).toEqual(['/etc/hosts', '~/notes.txt'])
    })

    test('Windows paths, but nothing on a server', () => {
        expect(linksIn('C:\\Users\\me\\a.txt', [windows])).toEqual(['C:\\Users\\me\\a.txt'])
        expect(linksIn('\\\\server\\share "\\\\server\\my share"', [windows])).toEqual([])
    })

    test('a link over several rows is found from each of them', () => {
        const buffer = screen(12, 'x', 'go https://e', '+xample.com/l', '+ong rest', 'https://b.test')
        for (const row of [1, 2, 3]) {
            expect(findLinks(printedLineAt(buffer, row), [url])).toMatchObject([
                { text: 'https://example.com/long', range: { start: { x: 4, y: 2 }, end: { x: 3, y: 4 } } },
            ])
        }
    })

    test('wide characters before a link and at the end of a row', () => {
        expect(findLinks(printedLineAt(screen(30, '日本 192.0.2.1'), 0), [ip])[0].range).toEqual({ start: { x: 6, y: 1 }, end: { x: 14, y: 1 } })
        // The last cell of the first row stays empty: 日 needs two
        expect(printedLineAt(screen(4, 'abc', '+日d'), 0).text).toBe('abc日d ')
    })

    test('a very long line is read only around the mouse', () => {
        const buffer = screen(10, ...Array.from({ length: 5000 }, (_, i) => (i ? '+' : '') + 'aaaaaaaaaa'))
        expect(printedLineAt(buffer, 2500).text.length).toBeLessThan(500)
    })

    test('only IP addresses and files need a key, and files only count in local tabs', () => {
        expect([url, ip, unix, windows].map(x => x.needsKey)).toEqual([false, true, true, true])
        expect(['local', 'ssh', 'telnet'].map(type => unix.appliesTo({ profile: { type } } as any))).toEqual([true, false, false])
    })

    test('what gets opened', async () => {
        url.handle('www.example.com')
        ip.handle('192.0.2.1:8443')
        await unix.handle('/tmp/a b#c')
        expect(opener.opened).toEqual(['http://www.example.com', 'http://192.0.2.1:8443', 'file:///tmp/a%20b%23c'])
    })
})
