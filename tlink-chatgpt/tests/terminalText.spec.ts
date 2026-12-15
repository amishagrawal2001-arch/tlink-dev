import { stripTerminalControls, TerminalTextCleaner } from '../src/utils/terminalText'

const ESC = '\x1b'
const BEL = '\x07'

describe('stripTerminalControls', () => {
    it('removes colour and cursor codes, including private CSI forms', () => {
        expect(stripTerminalControls(`${ESC}[1;32mup${ESC}[0m ${ESC}[?25h${ESC}[?2004h${ESC}[>4;1mdown${ESC}[K`)).toBe('up down')
    })

    it('removes OSC sequences ended by BEL or ST: prompt marks and window titles', () => {
        const fish = `${ESC}]133;C;cmdline_url=show%20arp${BEL}${ESC}]0;show arp ~/work${BEL}fish: Unknown command: show${ESC}]133;D;127${ESC}\\`
        expect(stripTerminalControls(fish)).toBe('fish: Unknown command: show')
    })

    it('removes an OSC that never ended, up to the end of its line', () => {
        expect(stripTerminalControls(`${ESC}]0;title without end\nnext line`)).toBe('\nnext line')
    })

    it('removes charset switches, keypad modes and stray control characters', () => {
        expect(stripTerminalControls(`${ESC}(B${ESC}=${ESC}>a${BEL}b\x00c`)).toBe('abc')
    })

    it('removes fish\'s missing-newline mark and its padding', () => {
        expect(stripTerminalControls('done⏎          \r\nnext')).toBe('done\r\nnext')
    })

    it('keeps text, tabs, line breaks and non-ASCII characters', () => {
        const text = 'et-0/0/2:0\tup\tup\r\nµs → 2.5 ms — ok\n'
        expect(stripTerminalControls(text)).toBe(text)
    })
})

describe('TerminalTextCleaner', () => {
    it('holds back a sequence split across chunks until it is complete', () => {
        const cleaner = new TerminalTextCleaner()
        const chunks = [`ok ${ESC}]133;C;cmdline_url=sh`, `ow%20arp${BEL}fish: Unknown`, ' command: show']
        expect(chunks.map(chunk => cleaner.push(chunk)).join('')).toBe('ok fish: Unknown command: show')
    })

    it('handles a split right after ESC and inside an ST terminator', () => {
        const cleaner = new TerminalTextCleaner()
        const out = [`a${ESC}`, `[31mb${ESC}]0;t${ESC}`, '\\c'].map(chunk => cleaner.push(chunk)).join('')
        expect(out).toBe('abc')
    })

    it('does not hold an OSC that already ended its line', () => {
        const cleaner = new TerminalTextCleaner()
        expect(cleaner.push(`${ESC}]0;broken\nrest`)).toBe('\nrest')
        expect(cleaner.flush()).toBe('')
    })

    it('flushes what is still held back', () => {
        const cleaner = new TerminalTextCleaner()
        expect(cleaner.push(`x${ESC}[3`)).toBe('x')
        expect(cleaner.flush()).toBe('[3')
    })
})
