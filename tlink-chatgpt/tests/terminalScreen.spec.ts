import { showsFullScreenProgram } from '../src/utils/terminalMode'

const tabOn = (type?: string) => ({ frontend: { xterm: { buffer: { active: type === undefined ? undefined : { type } } } } })

describe('showsFullScreenProgram', () => {
    test('the alternate screen (vim, less, top, tmux) is full-screen', () => {
        expect(showsFullScreenProgram(tabOn('alternate'))).toBe(true)
    })

    test('the normal screen (a shell prompt, or a command printing output) is not', () => {
        expect(showsFullScreenProgram(tabOn('normal'))).toBe(false)
    })

    test('the tab\'s own tracking counts when the switch never reached xterm', () => {
        // "Disable alternate screen" (the default) strips the switch, so xterm stays on its normal screen.
        expect(showsFullScreenProgram({ ...tabOn('normal'), fullScreenProgramActive: true })).toBe(true)
        expect(showsFullScreenProgram({ ...tabOn('normal'), fullScreenProgramActive: false })).toBe(false)
    })

    test('a tab that has not been drawn yet is not treated as full-screen', () => {
        expect(showsFullScreenProgram(tabOn())).toBe(false)
        expect(showsFullScreenProgram({ frontend: null })).toBe(false)
        expect(showsFullScreenProgram({})).toBe(false)
        expect(showsFullScreenProgram(null)).toBe(false)
        expect(showsFullScreenProgram(undefined)).toBe(false)
    })
})
