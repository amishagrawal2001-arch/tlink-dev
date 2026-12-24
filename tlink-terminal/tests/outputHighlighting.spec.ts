import { NEVER, Subject } from 'rxjs'
import { OutputAnalyzerDecorator } from '../src/features/outputAnalyzer'
import { applyOutputHighlighting, compileOutputHighlightRules, DEFAULT_OUTPUT_HIGHLIGHT_RULES } from '../src/outputHighlighting'

jest.mock('../src/api/baseTerminalTab.component', () => ({}))

const OLD_PATTERN = '^(\\s*\\d+\\s+\\d+\\s+\\d+\\s+)([1-9]\\d*)(\\s*)$'

const highlight = (text: string, rules: any[] = []) => applyOutputHighlighting(text, compileOutputHighlightRules({ enabled: true, skipIfAnsiPresent: true, rules }))

const orange = (text: string) => `\x1b[38;2;245;158;11m${text}\x1b[39m`

describe('highlighting', () => {
    test.each([
        ['the built-in rules', []],
        ['rules saved before', JSON.parse(JSON.stringify(DEFAULT_OUTPUT_HIGHLIGHT_RULES))
            .map((rule: any) => rule.captureGroup ? { ...rule, pattern: OLD_PATTERN } : rule)],
    ])('many empty lines take no time: %s', (_name, rules) => {
        const text = '\r\n'.repeat(20000)
        const start = Date.now()
        expect(highlight(text, rules)).toBe(text)
        expect(Date.now() - start).toBeLessThan(200)
    })

    test('the last of four counters stands out, as before', () => {
        expect(highlight('  0   12\t0   7  \r\n')).toBe(`  0   12\t0   ${orange('7')}  \r\n`)
        expect(highlight('0 0 0 0\r\n1 2 3 4\r\n5 6 7 8')).toBe(`0 0 0 0\r\n1 2 3 ${orange('4')}\r\n5 6 7 ${orange('8')}`)
    })

    test('a color chosen for this rule is kept', () => {
        const rule = { pattern: OLD_PATTERN, flags: 'm', color: '#010203', prefixGroup: 1, captureGroup: 2, suffixGroup: 3 }
        expect(highlight('1 2 3 4', [rule])).toBe('1 2 3 \x1b[38;2;1;2;3m4\x1b[39m')
    })

    test('numbers on separate lines are not one row', () => {
        expect(highlight('1\r\n2\r\n3\r\n4\r\n')).toBe('1\r\n2\r\n3\r\n4\r\n')
    })
})

describe('output analyzer', () => {
    function setUp () {
        const shown: string[] = []
        const decorator: any = new OutputAnalyzerDecorator(
            { create: () => ({ debug () {} }) } as any,
            { store: { terminal: { outputAnalyzer: { enabled: true, throttleMs: 0, patterns: [{ regex: 'link down', suggestion: 'check the cable' }] } } } } as any,
            { notice: (x: string) => shown.push(x) } as any,
            { platform: 'macOS' } as any,
        )
        const terminal: any = { sessionChanged$: NEVER, session: { binaryOutput$: new Subject<Buffer>(), closed$: NEVER } }
        decorator.attach(terminal)
        return {
            print: (text: string) => terminal.session.binaryOutput$.next(Buffer.from(text)),
            kept: () => decorator.lineBuffer.get(terminal).length,
            shown,
        }
    }

    test('output without line breaks doesn\'t pile up', () => {
        const t = setUp()
        for (let i = 0; i < 500; i++) {
            t.print('.'.repeat(1000))
        }
        expect(t.kept()).toBeLessThanOrEqual(10000)
        t.print(' link down\n')
        expect(t.shown).toEqual(['check the cable'])
        expect(t.kept()).toBe(0)
    })

    test('a line in pieces is read as one', () => {
        const t = setUp()
        t.print('xe-0/0/1 li')
        t.print('nk down\r')
        expect(t.shown).toEqual([])
        t.print('\nleaf1> ')
        expect(t.shown).toEqual(['check the cable'])
    })
})
