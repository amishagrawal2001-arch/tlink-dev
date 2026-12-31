import { createServer } from 'net'
import type { AddressInfo } from 'net'
import { Frame } from '../src/server/pixels'
import { ScreenInput } from '../src/server/screenInput'
import { ScreenServer, ServerParts } from '../src/server/screenServer'
import { TestViewer } from './testViewer'

const PASSWORD = 'aB3$xyz9'
const frame = (color: number): Frame => ({ width: 100, height: 80, pixels: new Uint32Array(8000).fill(0xff000000 + color) })
const until = async (what: () => boolean) => {
    for (let i = 0; i < 200 && !what(); i++) {
        await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(what()).toBe(true)
}

describe('the server that shares this screen', () => {
    let server: ScreenServer
    let show: (picture: Frame) => void
    let failed: (error: Error) => void
    let captures: number
    let running: number
    let events: string[]
    let refuseCapture: Error | null
    let input: { [k in 'key' | 'pointer' | 'releaseAll']: jest.Mock } | null
    let clipboard: string[]
    const open: TestViewer[] = []

    beforeEach(async () => {
        captures = running = 0
        events = []
        refuseCapture = null
        input = { key: jest.fn(), pointer: jest.fn(), releaseAll: jest.fn() }
        clipboard = []
        const parts: ServerParts = {
            source: () => ({
                start: async (onFrame, onFailed) => {
                    captures++
                    if (refuseCapture) {
                        throw refuseCapture
                    }
                    running++
                    show = onFrame
                    failed = onFailed
                    onFrame(frame(0x102030))
                },
                stop: () => { running = Math.max(0, running - 1) },
                area: () => ({ x: 0, y: 0, width: 200, height: 160 }),
            }),
            jpeg: async () => Buffer.alloc(1),
            approve: async () => true,
            input: () => input as unknown as ScreenInput | null,
            clipboard: text => clipboard.push(text),
        }
        server = new ScreenServer({ port: 0, network: false, password: PASSWORD, name: 'server-1' }, parts)
        server.event$.subscribe(text => events.push(text))
        await server.start()
    })

    afterEach(() => {
        open.splice(0).forEach(x => x.socket.destroy())
        server.stop()
    })

    const viewer = () => {
        const one = new TestViewer(server.port)
        open.push(one)
        return one
    }
    const joined = async () => {
        const one = viewer()
        expect(await one.login(PASSWORD)).toBe('')
        await one.start()
        return one
    }
    const key = (one: TestViewer, keysym: number) => one.socket.write(Buffer.from([4, 1, 0, 0, 0, 0, keysym >> 8, keysym & 0xff]))
    const pointer = (one: TestViewer, buttons: number) => one.socket.write(Buffer.from([5, buttons, 0, 10, 0, 20]))

    it('captures the screen once for everyone, and only while someone watches', async () => {
        const waiting = viewer()
        await waiting.login('wrong')
        await waiting.closed
        expect(captures).toBe(0)
        const [one, two] = [await joined(), await joined()]
        expect([captures, running, server.viewers.length]).toEqual([1, 1, 2])
        one.socket.destroy()
        await until(() => server.viewers.length === 1)
        expect(running).toBe(1)
        two.socket.destroy()
        await until(() => running === 0)
        await joined()
        expect(captures).toBe(2)
    })

    it('shows everyone the new picture', async () => {
        const all = [await joined(), await joined()]
        for (const one of all) {
            one.ask(false)
            await one.update()
            one.ask(true)
        }
        await new Promise(resolve => setTimeout(resolve, 30))
        show(frame(0x445566))
        for (const one of all) {
            await one.update()
            expect(one.picture[50]).toBe(0xff000000 + 0x445566)
        }
    })

    it('gives keyboard and pointer to one at a time', async () => {
        const [one, two] = [await joined(), await joined()]
        key(one, 0x61)
        await until(() => input!.key.mock.calls.length === 1)
        pointer(two, 0) // only moves: doesn't take over
        key(one, 0x62)
        await until(() => input!.key.mock.calls.length === 2)
        expect(input!.pointer).not.toHaveBeenCalled()
        expect(input!.releaseAll).not.toHaveBeenCalled()
        pointer(two, 1)
        await until(() => input!.pointer.mock.calls.length === 1)
        expect(input!.releaseAll).toHaveBeenCalledTimes(1) // what the first one still held
        expect(input!.pointer.mock.calls[0]).toEqual([expect.objectContaining({ x: 10, y: 20, buttons: 1 }), expect.objectContaining({ width: 100 }), { x: 0, y: 0, width: 200, height: 160 }])
        two.socket.destroy()
        await until(() => input!.releaseAll.mock.calls.length === 2)
    })

    it('takes nothing from viewers that may only look', async () => {
        const allowed = input!
        input = null
        const one = await joined()
        key(one, 0x61)
        pointer(one, 1)
        one.socket.write(Buffer.from([6, 0, 0, 0, 0, 0, 0, 2, 0x68, 0x69]))
        one.ask(false)
        await one.update()
        expect(allowed.key).not.toHaveBeenCalled()
        expect(allowed.pointer).not.toHaveBeenCalled()
        expect(clipboard).toEqual([])
    })

    it('goes on when the system refuses a key', async () => {
        input!.key.mockImplementation(() => { throw new Error('not allowed') })
        const one = await joined()
        key(one, 0x61)
        one.ask(false)
        await one.update()
        expect(events).toContain('The system refused a key or a click: not allowed')
    })

    it('says so when the system doesn\'t give the screen', async () => {
        refuseCapture = new Error('The system doesn\'t give NexTerm this screen.')
        const one = viewer()
        expect(await one.login(PASSWORD)).toBe('')
        one.socket.write(Buffer.from([1]))
        await one.closed
        await until(() => events.includes(refuseCapture!.message))
    })

    it('lets everyone go when the system ends the capture', async () => {
        const one = await joined()
        failed(new Error('The system ended the screen capture.'))
        await one.closed
        await until(() => events.some(x => x.includes('lost the picture')))
        expect(server.viewers).toEqual([])
    })

    it('has room for ten', async () => {
        const all = Array.from({ length: 10 }, viewer)
        await Promise.all(all.map(x => x.reader.read(12)))
        await viewer().closed
        all[0].socket.destroy()
        await until(() => events.length > 0)
        await joined()
    })

    it('ends for everyone when it stops', async () => {
        const [one, two] = [await joined(), await joined()]
        server.stop()
        await Promise.all([one.closed, two.closed, viewer().closed])
        expect(running).toBe(0)
    })

    it('says when the port is taken', async () => {
        const other = createServer()
        await new Promise<void>(resolve => { other.listen(0, '127.0.0.1', resolve) })
        const { port } = other.address() as AddressInfo
        const second = new ScreenServer({ port, network: false, password: PASSWORD, name: '' }, {} as ServerParts)
        await expect(second.start()).rejects.toThrow(`Port ${port} is taken, often by the system's own screen sharing. Choose another, such as ${port + 1}.`)
        other.close()
    })

    it('can be reached from this computer only', () => {
        expect((server as any).server.address().address).toBe('127.0.0.1')
    })
})
