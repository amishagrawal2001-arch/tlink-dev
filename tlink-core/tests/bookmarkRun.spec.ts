import { runBookmarkCommand } from '../src/bookmarkRun'

const terminal = () => {
    const sent: string[] = []
    return { sent, sendInput (data: string) { sent.push(data) } }
}

describe('runBookmarkCommand', () => {
    it('types the command and presses Enter in a terminal tab', () => {
        const tab = terminal()
        expect(runBookmarkCommand(tab, 'show interfaces terse')).toBe(true)
        expect(tab.sent).toEqual(['show interfaces terse\r'])
    })

    it('runs in the focused pane of a split tab', () => {
        const left = terminal()
        const right = terminal()
        const split = { getFocusedTab: () => right, children: [left, right] }
        expect(runBookmarkCommand(split, 'uptime')).toBe(true)
        expect(right.sent).toEqual(['uptime\r'])
        expect(left.sent).toEqual([])
    })

    it('enters every line of a multi-line command, without a doubled Enter at the end', () => {
        const tab = terminal()
        runBookmarkCommand(tab, 'cd /tmp\nls -la\n')
        expect(tab.sent).toEqual(['cd /tmp\rls -la\r'])
        const crlf = terminal()
        runBookmarkCommand(crlf, 'a\r\nb\r\n\r\n')
        expect(crlf.sent).toEqual(['a\rb\r'])
    })

    it('is false, typing nothing, when no terminal is focused', () => {
        expect(runBookmarkCommand(null, 'ls')).toBe(false)
        expect(runBookmarkCommand(undefined, 'ls')).toBe(false)
        // A tab that isn't a terminal (settings, AI Chat, a split with nothing focused).
        expect(runBookmarkCommand({ title: 'Settings' }, 'ls')).toBe(false)
        expect(runBookmarkCommand({ getFocusedTab: () => null }, 'ls')).toBe(false)
        // The panel used to write to any `session` it found; that isn't a terminal either.
        expect(runBookmarkCommand({ session: { write: () => undefined } }, 'ls')).toBe(false)
    })

    it('types nothing for a blank command but counts it as run', () => {
        const tab = terminal()
        expect(runBookmarkCommand(tab, '  \n')).toBe(true)
        expect(tab.sent).toEqual([])
    })
})
