// ConnectableTerminalTabComponent with made-up connections and a clock the test moves.
jest.mock('../src/api/baseTerminalTab.component', () => require('./stubs/baseTab'))

import { ConnectableTerminalTabComponent } from '../src/api/connectableTerminalTab.component'
import { reconnectDelay } from '../src/reconnectDelay'
import { BaseSession } from '../src/session'

const logger: any = { info () {}, debug () {}, warn () {}, error () {} }

class TestSession extends BaseSession {
    constructor () { super(logger) }
    async start () { this.open = true }
    write () {}
    resize () {}
    kill () {}
    async gracefullyKillProcess () {}
    supportsWorkingDirectory () { return false }
    async getWorkingDirectory () { return null }
}

/** Like the telnet and serial tabs. `reachable`: whether connecting works. */
class TestTab extends (ConnectableTerminalTabComponent as any) {
    attempts: number[] = []
    reachable = true

    constructor (behaviorOnSessionEnd: string, options: any = {}) {
        super({})
        this.profile = { type: 'telnet', behaviorOnSessionEnd, ...options }
    }

    async initializeSession () {
        await super.initializeSession()
        this.attempts.push(Date.now())
        const session = new TestSession()
        this.setSession(session)
        if (!this.reachable) {
            this.write('X\r\n')
            this.onConnectionFailed?.()
            return
        }
        await session.start()
    }

    async connect () {
        this.onFrontendReady()
        await jest.advanceTimersByTimeAsync(0)
    }

    async drop () {
        await this.session.destroy()
        await jest.advanceTimersByTimeAsync(0)
    }

    async wait (seconds: number) {
        await jest.advanceTimersByTimeAsync(seconds * 1000)
    }

    /** Seconds between one try and the next. */
    get gaps () {
        return this.attempts.slice(1).map((time: number, i: number) => Math.round((time - this.attempts[i]) / 1000))
    }
}

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

test('the delays grow up to half a minute', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 100, 5000].map(reconnectDelay)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000])
})

describe('a tab that reconnects by itself', () => {
    test('waits before it tries again, and says so', async () => {
        const tab = new TestTab('reconnect')
        await tab.connect()
        await tab.wait(60)
        await tab.drop()
        expect(tab.attempts).toHaveLength(1)
        expect(tab.text).toContain('Reconnecting in 1 s. Press any key to reconnect now.')
        await tab.wait(1)
        expect(tab.attempts).toHaveLength(2)
        expect(tab.session.open).toBe(true)
    })

    test('keeps trying while the device restarts, less and less often', async () => {
        const tab = new TestTab('reconnect')
        await tab.connect()
        await tab.wait(60)
        tab.reachable = false
        await tab.drop()
        await tab.wait(300)
        expect(tab.gaps.slice(1, 7)).toEqual([2, 4, 8, 16, 30, 30])
        tab.reachable = true
        await tab.wait(30)
        expect(tab.session.open).toBe(true)
        const { length } = tab.attempts
        await tab.wait(600)
        expect(tab.attempts).toHaveLength(length)
    })

    test('a device that accepts and drops at once is not hammered', async () => {
        const tab = new TestTab('reconnect')
        await tab.connect()
        for (const delay of [1, 2, 4, 8, 16, 30, 30]) {
            tab.text = ''
            await tab.drop()
            expect(tab.text).toContain(`in ${delay} s`)
            await tab.wait(delay)
            expect(tab.session.open).toBe(true)
        }
    })

    describe('with a login script', () => {
        const login = async (tab: any) => {
            tab.session.setLoginScriptsOptions({ scripts: [{ expect: 'Password:', send: 'made-up' }] })
            tab.session.feedFromSession?.(Buffer.from('Password:')) ?? tab.session.emitOutput(Buffer.from('Password:'))
            await tab.wait(0)
        }

        test('stops after three logins that didn\'t last, also when the device takes a minute to hang up', async () => {
            for (const seconds of [1, 60]) {
                const tab = new TestTab('reconnect')
                await tab.connect()
                for (let i = 0; i < 3; i++) {
                    await login(tab)
                    await tab.wait(seconds)
                    await tab.drop()
                    if (i < 2) {
                        await tab.wait(30)
                    }
                }
                expect(tab.text).toContain('Not reconnecting by itself any more')
                await tab.wait(3600)
                expect(tab.attempts).toHaveLength(3)

                // A key starts over
                tab.input$.next(Buffer.from('x'))
                await tab.wait(0)
                expect(tab.attempts).toHaveLength(4)
                await login(tab)
                await tab.drop()
                await tab.wait(30)
                expect(tab.attempts).toHaveLength(5)
            }
        })

        test('goes on when the sessions worked, or ended before the login', async () => {
            const tab = new TestTab('reconnect')
            await tab.connect()
            for (let i = 0; i < 5; i++) {
                await login(tab)
                await tab.wait(300)
                await tab.drop()
                await tab.wait(30)
            }
            for (let i = 0; i < 5; i++) {
                await tab.drop()
                await tab.wait(30)
            }
            expect(tab.attempts).toHaveLength(11)
            expect(tab.text).not.toContain('Not reconnecting')
        })
    })

    test('the delays start over after a connection that worked', async () => {
        const tab = new TestTab('reconnect')
        await tab.connect()
        await tab.drop()
        await tab.wait(1)
        await tab.drop()
        expect(tab.text).toContain('in 2 s')
        await tab.wait(2)
        await tab.wait(60)
        tab.text = ''
        await tab.drop()
        expect(tab.text).toContain('in 1 s')
    })

    test('a key press reconnects right away, once', async () => {
        const tab = new TestTab('reconnect')
        await tab.connect()
        tab.reachable = false
        await tab.drop()
        await tab.wait(20)
        const { length } = tab.attempts
        tab.reachable = true
        tab.input$.next(Buffer.from('x'))
        tab.input$.next(Buffer.from('y'))
        await tab.wait(0)
        expect(tab.attempts).toHaveLength(length + 1)
        await tab.wait(120)
        expect(tab.attempts).toHaveLength(length + 1)
        expect(tab.session.open).toBe(true)
    })

    test('stops when the tab is closed', async () => {
        const tab = new TestTab('reconnect')
        await tab.connect()
        await tab.drop()
        await tab.destroy()
        tab.input$.next(Buffer.from('x'))
        await tab.wait(120)
        await tab.reconnect()
        expect(tab.attempts).toHaveLength(1)
        expect(jest.getTimerCount()).toBe(0)
    })

    test('stops at Disconnect, and a key still reconnects', async () => {
        const tab = new TestTab('reconnect')
        await tab.connect()
        await tab.drop()
        await tab.disconnect()
        await tab.wait(120)
        expect(tab.attempts).toHaveLength(1)
        expect(tab.text).toContain('Press any key to reconnect\r\n')
        tab.input$.next(Buffer.from('x'))
        await tab.wait(0)
        expect(tab.attempts).toHaveLength(2)
    })

    test('Disconnect on an open connection keeps the tab and doesn\'t reconnect', async () => {
        const tab = new TestTab('reconnect')
        await tab.connect()
        await tab.disconnect()
        await tab.wait(120)
        expect(tab.attempts).toHaveLength(1)
        expect(tab.closedTab).toBe(false)
        expect(tab.text).toContain('Press any key to reconnect\r\n')
    })

    test('reconnects by itself again after Disconnect and Reconnect', async () => {
        const tab = new TestTab('reconnect')
        await tab.connect()
        await tab.disconnect()
        await tab.reconnect()
        await tab.wait(60)
        await tab.drop()
        await tab.wait(1)
        expect(tab.attempts).toHaveLength(3)
    })

    test('a first connection that fails is not repeated, only offered', async () => {
        const tab = new TestTab('reconnect')
        tab.reachable = false
        await tab.connect()
        await tab.wait(120)
        expect(tab.attempts).toHaveLength(1)
        expect(tab.text).toContain('Press any key to reconnect\r\n')
        tab.reachable = true
        tab.input$.next(Buffer.from('x'))
        await tab.wait(0)
        expect(tab.session.open).toBe(true)
    })

    test('failed tries don\'t repeat the earlier output', async () => {
        const tab = new TestTab('reconnect', { clearServiceMessagesOnConnect: true })
        await tab.connect()
        await tab.wait(60)
        tab.reachable = false
        await tab.drop()
        await tab.wait(60)
        expect(tab.restored).toBe(0)
        tab.reachable = true
        await tab.wait(30)
        expect(tab.restored).toBe(1)
    })
})

describe('the other settings', () => {
    test('"keep" offers to reconnect, and one key does it, once', async () => {
        const tab = new TestTab('keep')
        await tab.connect()
        await tab.drop()
        await tab.wait(120)
        expect(tab.attempts).toHaveLength(1)
        expect(tab.text.match(/Press any key to reconnect\r\n/g)).toHaveLength(1)
        tab.input$.next(Buffer.from('x'))
        tab.input$.next(Buffer.from('y'))
        await tab.wait(0)
        expect(tab.attempts).toHaveLength(2)
        expect(tab.session.open).toBe(true)
    })

    test('"keep": a failed try offers again', async () => {
        const tab = new TestTab('keep')
        await tab.connect()
        await tab.drop()
        tab.reachable = false
        for (let i = 0; i < 3; i++) {
            tab.input$.next(Buffer.from('x'))
            await tab.wait(1)
        }
        expect(tab.attempts).toHaveLength(4)
        expect(tab.text.match(/Press any key to reconnect\r\n/g)).toHaveLength(4)
    })

    test('"close" closes the tab', async () => {
        const tab = new TestTab('close')
        await tab.connect()
        await tab.drop()
        await tab.wait(120)
        expect(tab.closedTab).toBe(true)
        expect(tab.attempts).toHaveLength(1)
    })
})
