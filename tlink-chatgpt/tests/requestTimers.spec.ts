import { createRequestTimers, describeTimeout } from '../src/providers/requestTimers'

describe('createRequestTimers', () => {
    beforeEach(() => { jest.useFakeTimers() })
    afterEach(() => { jest.useRealTimers() })

    it('times out with first-byte when no response arrives', () => {
        const onTimeout = jest.fn()
        const timers = createRequestTimers(45_000, 45_000, onTimeout)
        jest.advanceTimersByTime(44_999)
        expect(onTimeout).not.toHaveBeenCalled()
        jest.advanceTimersByTime(1)
        expect(onTimeout).toHaveBeenCalledWith('first-byte')
        expect(timers.firedKind).toBe('first-byte')
    })

    it('does not cut off a long stream that keeps sending chunks (the reported bug)', () => {
        const onTimeout = jest.fn()
        const timers = createRequestTimers(45_000, 45_000, onTimeout)
        jest.advanceTimersByTime(2_000)
        timers.headersReceived()
        // A 90 s reply at a chunk every 2 s — twice the old total limit.
        for (let t = 0; t < 90_000; t += 2_000) {
            timers.bytesReceived()
            jest.advanceTimersByTime(2_000)
        }
        expect(onTimeout).not.toHaveBeenCalled()
        timers.clear()
    })

    it('times out with idle when a started stream stalls', () => {
        const onTimeout = jest.fn()
        const timers = createRequestTimers(45_000, 30_000, onTimeout)
        timers.headersReceived()
        timers.bytesReceived()
        jest.advanceTimersByTime(30_000)
        expect(onTimeout).toHaveBeenCalledWith('idle')
        expect(timers.firedKind).toBe('idle')
    })

    it('headers stop the first-byte timer', () => {
        const onTimeout = jest.fn()
        const timers = createRequestTimers(10_000, 60_000, onTimeout)
        jest.advanceTimersByTime(9_000)
        timers.headersReceived()
        jest.advanceTimersByTime(20_000)
        expect(onTimeout).not.toHaveBeenCalled()
        timers.clear()
    })

    it('clear() cancels everything', () => {
        const onTimeout = jest.fn()
        const timers = createRequestTimers(1_000, 1_000, onTimeout)
        timers.clear()
        jest.advanceTimersByTime(10_000)
        expect(onTimeout).not.toHaveBeenCalled()
    })

    it('fires only once', () => {
        const onTimeout = jest.fn()
        const timers = createRequestTimers(1_000, 1_000, onTimeout)
        jest.advanceTimersByTime(1_000)
        timers.bytesReceived()
        jest.advanceTimersByTime(5_000)
        expect(onTimeout).toHaveBeenCalledTimes(1)
    })
})

describe('describeTimeout', () => {
    it('distinguishes a stall from no response', () => {
        expect(describeTimeout('idle', 45_000, 45_000)).toMatch(/stalled.*45s/)
        expect(describeTimeout('first-byte', 120_000, 45_000)).toMatch(/120s waiting for a response/)
        expect(describeTimeout(null, 45_000, 45_000)).toMatch(/45s waiting/)
    })
})
