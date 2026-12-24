import { Subject } from 'rxjs'
import { randomBytes } from 'crypto'
import { ZModemDecorator } from '../src/features/zmodem'

const ZModem = require('zmodem.js')

const wait = (ms = 0) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** A file whose writes take different times, like a real one: started together, they land in any order. */
class SlowDownload {
    written: Buffer[] = []
    closed = false
    cancelled = false
    started = 0
    failAt = Infinity
    failSave = false

    constructor (public name: string) {}

    async write (data: Uint8Array): Promise<void> {
        const n = ++this.started
        await wait(n % 3 * 3)
        if (n >= this.failAt) {
            throw new Error('no space left on device')
        }
        if (this.cancelled || this.closed) {
            return
        }
        this.written.push(Buffer.from(data))
    }

    getCompletedBytes () { return this.bytes.length }
    isCancelled () { return this.cancelled }
    close () { this.closed = true }
    cancel () { this.cancelled = true; this.close() }
    async saved () {
        if (this.failSave) {
            throw new Error('permission denied')
        }
    }

    get bytes () { return Buffer.concat(this.written) }
}

/**
 * A terminal with the ZMODEM middleware, and `sz` (zmodem.js) on the other end of the line.
 * `pauseAt`: it stops sending after that many bytes, until resume() is called.
 */
async function setUp (files: { name: string, data: Buffer }[], prepare: (d: SlowDownload) => void = () => null, pauseAt = Infinity) {
    const downloads: SlowDownload[] = []
    const platform = {
        startDownload: async (name: string) => {
            const download = new SlowDownload(name)
            prepare(download)
            downloads.push(download)
            return download
        },
    }
    const middlewares: any[] = []
    const log = { create: () => ({ info () {}, warn () {}, error () {}, debug () {} }) }
    const decorator = new ZModemDecorator(log as any, {} as any, platform as any)
    decorator.attach({
        session: { middleware: { unshift: (m: any) => middlewares.push(m) } },
        sessionChanged$: new Subject(),
    } as any)
    await wait()
    const [middleware] = middlewares
    let screen = ''
    middleware.outputToTerminal$.subscribe((d: Buffer) => { screen += d.toString('latin1') })

    let line = Buffer.alloc(0)
    let connected = true
    const deliver = () => {
        while (connected && line.length) {
            const packet = Buffer.from(line.subarray(0, 32768))
            line = line.subarray(packet.length)
            middleware.feedFromSession(packet)
        }
    }
    let resume: () => void = () => null
    const resumed = new Promise<void>(resolve => { resume = resolve })
    const remoteDone = new Promise<void>((resolve, reject) => {
        const remote = new ZModem.Sentry({
            to_terminal () {},
            on_retract () {},
            sender: (octets: number[]) => {
                line = Buffer.concat([line, Buffer.from(octets)])
                setImmediate(deliver)
            },
            on_detect: async (detection: any) => {
                try {
                    const session = detection.confirm()
                    for (const { name, data } of files) {
                        const transfer = await session.send_offer({ name, size: data.length })
                        for (let i = 0; i < data.length; i += 1024) {
                            transfer.send(data.subarray(i, i + 1024))
                            if (i % 32768 === 0) {
                                await wait()
                            }
                            if (i === pauseAt) {
                                await resumed
                            }
                        }
                        await transfer.end()
                    }
                    await session.close()
                    resolve()
                } catch (e) {
                    reject(e)
                }
            },
        })
        middleware.outputToSession$.subscribe((d: Buffer) => {
            try {
                remote.consume(d)
            } catch {
                // It was told to stop
            }
        })
    })
    remoteDone.catch(() => null)
    middleware.feedFromSession(Buffer.from('rz\r**\x18B00000000000000\r\x8a\x11', 'latin1'))
    return {
        middleware, downloads, remoteDone, resume,
        screen: () => screen,
        disconnect: () => {
            connected = false
            middleware.close()
        },
        remoteSays: (data: Buffer) => middleware.feedFromSession(data),
    }
}

async function until (condition: () => boolean, ms = 4000) {
    for (let waited = 0; !condition() && waited < ms; waited += 5) {
        await wait(5)
    }
}

describe('ZMODEM download', () => {
    beforeAll(() => {
        // zmodem.js says a lot
        for (const method of ['debug', 'warn', 'error'] as const) {
            jest.spyOn(console, method).mockImplementation(() => undefined)
        }
    })

    afterAll(() => {
        jest.restoreAllMocks()
    })

    test('the file on disk is the file that was sent', async () => {
        const data = randomBytes(200 * 1024 + 17)
        const t = await setUp([{ name: 'image.bin', data }])
        await t.remoteDone
        await until(() => t.screen().includes('Complete'))
        expect(t.downloads[0].bytes.equals(data)).toBe(true)
        expect(t.downloads[0].closed).toBe(true)
        expect(t.downloads[0].cancelled).toBe(false)
        expect(t.screen()).toContain('Received')
    })

    test('"Received" and "Complete" come once everything is written', async () => {
        const data = randomBytes(64 * 1024)
        let bytesWhenReceived = -1
        const t = await setUp([{ name: 'image.bin', data }])
        t.middleware.outputToTerminal$.subscribe((d: Buffer) => {
            if (d.toString().includes('Received')) {
                bytesWhenReceived = t.downloads[0].bytes.length
            }
        })
        await t.remoteDone
        await until(() => t.screen().includes('Complete'))
        expect(bytesWhenReceived).toBe(data.length)
        expect(t.screen().indexOf('Received')).toBeLessThan(t.screen().indexOf('Complete'))
    })

    test('several files in one transfer', async () => {
        const files = ['a.bin', 'b.bin', 'c.bin'].map(name => ({ name, data: randomBytes(50 * 1024) }))
        const t = await setUp(files)
        await t.remoteDone
        await until(() => t.screen().includes('Complete'))
        expect(t.downloads.map(x => x.name)).toEqual(['a.bin', 'b.bin', 'c.bin'])
        files.forEach((file, i) => expect(t.downloads[i].bytes.equals(file.data)).toBe(true))
        expect(t.screen().match(/Received/g)).toHaveLength(3)
    })

    test('a failed write is reported, and the part is not left as a finished file', async () => {
        const t = await setUp([{ name: 'image.bin', data: randomBytes(300 * 1024) }], d => { d.failAt = 20 })
        await until(() => t.downloads[0]?.cancelled)
        await wait(50)
        expect(t.downloads[0].cancelled).toBe(true)
        expect(t.screen()).toContain('Error')
        expect(t.screen()).toContain('no space left on device')
        expect(t.screen()).not.toContain('Received')
    })

    test('a write that fails after the last byte came in is reported too', async () => {
        const data = randomBytes(8 * 1024)
        const t = await setUp([{ name: 'a.bin', data }, { name: 'b.bin', data }], d => {
            if (d.name === 'a.bin') {
                d.failAt = 8
            }
        })
        await t.remoteDone
        await until(() => t.screen().includes('Complete'))
        expect(t.downloads[0].cancelled).toBe(true)
        expect(t.screen()).toContain('no space left on device')
        // The next file isn't skipped for it
        expect(t.downloads[1].bytes.equals(data)).toBe(true)
        expect(t.screen().match(/Received/g)).toHaveLength(1)
    })

    test('a file that can\'t be put in place is an error', async () => {
        const t = await setUp([{ name: 'image.bin', data: randomBytes(4096) }], d => { d.failSave = true })
        await t.remoteDone
        await until(() => t.screen().includes('Complete'))
        expect(t.screen()).toContain('permission denied')
        expect(t.screen()).not.toContain('Received')
    })

    test('Ctrl-C cancels', async () => {
        const t = await setUp([{ name: 'image.bin', data: randomBytes(256 * 1024) }], undefined, 65536)
        await until(() => t.downloads[0]?.written.length > 5)
        t.middleware.feedFromTerminal(Buffer.from([3]))
        await until(() => t.screen().includes('Canceled'))
        expect(t.downloads[0].cancelled).toBe(true)
        expect(t.screen()).toContain('Canceled')
        expect(t.screen()).not.toContain('Received')
    })

    test('cancelled in the list of transfers: not "Received"', async () => {
        const t = await setUp([{ name: 'image.bin', data: randomBytes(256 * 1024) }], undefined, 65536)
        await until(() => t.downloads[0]?.written.length > 5)
        t.downloads[0].cancel()
        t.resume()
        await until(() => t.screen().includes('Canceled'))
        expect(t.screen()).toContain('Canceled')
        expect(t.screen()).not.toContain('Received')
    })

    test('the connection drops: the download ends instead of hanging', async () => {
        const t = await setUp([{ name: 'image.bin', data: randomBytes(256 * 1024) }], undefined, 65536)
        await until(() => t.downloads[0]?.written.length > 5)
        t.disconnect()
        await until(() => t.downloads[0].cancelled)
        expect(t.downloads[0].cancelled).toBe(true)
    })

    test('the sender gives up: the download ends, and the terminal shows output again', async () => {
        const t = await setUp([{ name: 'image.bin', data: randomBytes(256 * 1024) }], undefined, 65536)
        await until(() => t.downloads[0]?.written.length > 5)
        t.remoteSays(Buffer.from([24, 24, 24, 24, 24]))
        await until(() => t.downloads[0].cancelled)
        expect(t.downloads[0].cancelled).toBe(true)
        expect(t.screen()).not.toContain('Received')
        await wait(20)
        t.remoteSays(Buffer.from('leaf1$ '))
        expect(t.screen()).toMatch(/leaf1\$ $/)
    })
})
