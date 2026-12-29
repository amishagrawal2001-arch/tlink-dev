import * as net from 'net'
import { answers, ReconnectWatch } from '../src/services/reconnect'

test('answers: something listens there, or not', async () => {
    const server = net.createServer(s => s.destroy())
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
    const { port } = server.address() as net.AddressInfo
    expect(await answers('127.0.0.1', port)).toBe(true)
    await new Promise(resolve => { server.close(resolve) })
    expect(await answers('127.0.0.1', port)).toBe(false)
    expect(await answers('no-such-host.invalid', port)).toBe(false)
})

describe('when to start afresh', () => {
    let up: boolean
    let restarts: number
    let watch: ReconnectWatch
    const start = (everySec: number | null = 10) => { watch = new ReconnectWatch(async () => up, everySec, () => { restarts++ }) }
    const sec = (n: number) => jest.advanceTimersByTimeAsync(n * 1000)
    beforeEach(() => {
        jest.useFakeTimers()
        up = true
        restarts = 0
    })
    afterEach(() => {
        watch.stop()
        jest.useRealTimers()
    })

    test('not while all is well', async () => {
        start()
        for (let i = 0; i < 30; i++) {
            watch.value()
            await sec(10)
        }
        expect(restarts).toBe(0)
    })

    test('when the device is back, once', async () => {
        start()
        up = false
        watch.lost()
        await sec(100)
        expect(restarts).toBe(0)
        up = true
        await sec(5)
        expect(restarts).toBe(1)
        await sec(100)
        expect(restarts).toBe(1)
    })

    test('not when gnmic was quicker', async () => {
        start()
        up = false
        watch.lost()
        await sec(20)
        watch.value()
        up = true
        await sec(9)
        expect(restarts).toBe(0)
    })

    test('a short break is left to gnmic, a long one isn\'t', async () => {
        start()
        watch.lost()
        await sec(29)
        expect(restarts).toBe(0)
        await sec(7)
        expect(restarts).toBe(1)
    })

    test('when values that came regularly don\'t any more: the computer slept', async () => {
        start()
        for (let i = 0; i < 4; i++) {
            watch.value()
            await sec(10)
        }
        await sec(25)
        expect(restarts).toBe(0)
        await sec(15)
        expect(restarts).toBe(1)
    })

    test('silence of a device that sends something only once is no reason', async () => {
        start()
        watch.value()
        await sec(1)
        watch.value()
        await sec(600)
        expect(restarts).toBe(0)
    })

    test('nor is it when values only come on a change', async () => {
        start(null)
        watch.value()
        await sec(100)
        watch.value()
        await sec(600)
        expect(restarts).toBe(0)
    })
})
