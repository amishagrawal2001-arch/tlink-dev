import { heldOutputMessage, startTerminalScreen, terminalNeedsScreen, terminalNotStarted, terminalOutputHeld, awaitingFirstOutput } from '../src/utils/heldOutput'

describe('terminalOutputHeld', () => {
    it('is true for a connected tab whose screen has not started', () => {
        expect(terminalOutputHeld({ frontendIsReady: false, session: { open: true } })).toBe(true)
    })

    it('is false once the screen has started', () => {
        expect(terminalOutputHeld({ frontendIsReady: true, session: { open: true } })).toBe(false)
    })

    it('is false without an open session (the disconnected checks handle that)', () => {
        expect(terminalOutputHeld({ frontendIsReady: false, session: { open: false } })).toBe(false)
        expect(terminalOutputHeld({ frontendIsReady: false, session: null })).toBe(false)
    })

    it('is false for objects that are not real terminal tabs', () => {
        expect(terminalOutputHeld({ session: { open: true } })).toBe(false)
    })
})

describe('terminalNotStarted', () => {
    it('is true for a restored tab with no session yet (a local terminal starts when shown)', () => {
        expect(terminalNotStarted({ frontendIsReady: false, session: null })).toBe(true)
        expect(terminalNotStarted({ frontendIsReady: false })).toBe(true)
        expect(terminalNeedsScreen({ frontendIsReady: false, session: null })).toBe(true)
    })

    it('is false once started, for a closed session (disconnected) and for non-terminal objects', () => {
        expect(terminalNotStarted({ frontendIsReady: true, session: { open: true } })).toBe(false)
        expect(terminalNotStarted({ frontendIsReady: false, session: { open: false } })).toBe(false)
        expect(terminalNotStarted({ session: null })).toBe(false)
        expect(terminalNeedsScreen({ frontendIsReady: false, session: { open: false } })).toBe(false)
        expect(terminalNeedsScreen({ frontendIsReady: false, session: { open: true } })).toBe(true)
    })
})

describe('startTerminalScreen', () => {
    it('does nothing when the screen has already started', async () => {
        const show = jest.fn()
        const restore = jest.fn()
        expect(await startTerminalScreen({ started: () => true, show, restore }, 200, 10)).toBe(true)
        expect(show).not.toHaveBeenCalled()
        expect(restore).not.toHaveBeenCalled()
    })

    it('shows the tab, waits for its screen, then goes back', async () => {
        let started = false
        const calls: string[] = []
        const result = await startTerminalScreen({
            started: () => started,
            show: () => {
                calls.push('show')
                setTimeout(() => { started = true }, 30)
            },
            restore: () => calls.push('restore'),
        }, 1000, 5)
        expect(result).toBe(true)
        expect(calls).toEqual(['show', 'restore'])
    })

    it('goes back and reports false when the screen never starts', async () => {
        const restore = jest.fn()
        const startedAt = Date.now()
        expect(await startTerminalScreen({ started: () => false, show: () => undefined, restore }, 60, 10)).toBe(false)
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(50)
        expect(restore).toHaveBeenCalledTimes(1)
    })

    it('goes back even when showing the tab throws', async () => {
        const restore = jest.fn()
        await expect(startTerminalScreen({ started: () => false, show: () => { throw new Error('gone') }, restore }, 60, 10)).rejects.toThrow('gone')
        expect(restore).toHaveBeenCalledTimes(1)
    })
})

describe('heldOutputMessage', () => {
    it('says nothing was sent and what the user can do', () => {
        const message = heldOutputMessage('switch-a')
        expect(message).toMatch(/^Not sent: switch-a /)
        expect(message).toContain('Click its tab once')
    })
})

describe('awaitingFirstOutput', () => {
    it('is true on a blank screen and right after the history-restored banner', () => {
        expect(awaitingFirstOutput(['', ''])).toBe(true)
        expect(awaitingFirstOutput([])).toBe(true)
        expect(awaitingFirstOutput(['user@sw-a:~$ exit', '', ' *  History restored ', '', ''])).toBe(true)
    })

    it('is false once the session printed something, even before its prompt', () => {
        expect(awaitingFirstOutput([' *  History restored ', '', 'Last login: Mon Dec 21', ''])).toBe(false)
        expect(awaitingFirstOutput(['user@sw-a:~$ ping 10.0.0.1', '64 bytes from 10.0.0.1', ''])).toBe(false)
    })
})
