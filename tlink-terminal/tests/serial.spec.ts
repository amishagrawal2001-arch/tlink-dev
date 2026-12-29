// The real serial session and port stream, on a port that only writes down what it gets.
jest.mock('../../tlink-serial/src/services/serial.service', () => ({ SerialService: class {} }))

import { SerialSession } from '../../tlink-serial/src/api'
import { byteDelay } from '../../tlink-serial/src/slowFeed'

const logger = { info () {}, debug () {}, warn () {}, error () {} }

async function open (options: any) {
    const writes: { data: string, at: number }[] = []
    const port = {
        isOpen: true,
        write: async (data: Buffer) => { writes.push({ data: data.toString(), at: performance.now() }) },
        read: () => new Promise(() => null),
        update: async () => null,
        close: async () => null,
        drain: async () => null,
    }
    const service: any = {
        create: () => logger,
        attach () {},
        forget () {},
        detectBinding: () => ({ open: async () => port }),
        run: (f: any) => f(),
        runOutsideAngular: (f: any) => f(),
        error () {},
    }
    const session: any = new SerialSession({ get: () => service } as any, { options: { port: '/dev/null', baudrate: 9600, input: {}, scripts: [], ...options } } as any)
    await session.start()
    return { session, writes, text: () => writes.map(w => w.data).join('') }
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Until so much was written, and a moment more for anything that shouldn't come. A busy computer may need long. */
async function written (count: () => number, expected: number) {
    for (let i = 0; i < 200 && count() < expected; i++) { await pause(20) }
    await pause(20)
}

const TEXT = 'set system host-name leaf1\r'

test('slow feed: one byte at a time, with a pause after each, in order', async () => {
    const t = await open({ slowSend: true })
    t.session.feedFromTerminal(Buffer.from(TEXT.slice(0, 10)))
    t.session.feedFromTerminal(Buffer.from(TEXT.slice(10)))
    await written(() => t.writes.length, TEXT.length)
    expect(t.text()).toBe(TEXT)
    expect(t.writes.every(w => w.data.length === 1)).toBe(true)
    // On average: on a busy computer one write can come late, and the next right after it.
    const took = t.writes[t.writes.length - 1].at - t.writes[0].at
    expect(took / (t.writes.length - 1)).toBeGreaterThan(1)
    await t.session.destroy()
})

test('slow feed: a letter of more than one byte arrives whole', async () => {
    const t = await open({ slowSend: true })
    const raw: Buffer[] = []
    t.session.serial.write = (d: Buffer) => raw.push(d)
    t.session.feedFromTerminal(Buffer.from('é✓'))
    await written(() => raw.length, 5)
    expect(raw).toHaveLength(5)
    expect(Buffer.concat(raw).toString()).toBe('é✓')
    await t.session.destroy()
})

test('slow feed: nothing more is sent once the session has ended', async () => {
    const t = await open({ slowSend: true })
    t.session.feedFromTerminal(Buffer.from(TEXT))
    await pause(10)
    await t.session.destroy()
    const { length } = t.writes
    expect(length).toBeGreaterThan(0)
    expect(length).toBeLessThan(TEXT.length)
    await pause(100)
    expect(t.writes).toHaveLength(length)
})

test('without it everything goes out at once', async () => {
    const t = await open({})
    t.session.feedFromTerminal(Buffer.from(TEXT))
    await written(() => t.writes.length, 1)
    expect(t.writes.map(w => w.data)).toEqual([TEXT])
    await t.session.destroy()
})

test('the pause fits the speed', () => {
    expect([110, 9600, 115200, NaN].map(byteDelay)).toEqual([219, 3, 2, 3])
})
