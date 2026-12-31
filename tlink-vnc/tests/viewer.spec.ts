import { createServer, Server } from 'net'
import type { AddressInfo } from 'net'
import { Viewer, ViewerHost, ViewerInput } from '../src/server/viewer'
import { LoginAttempts } from '../src/server/vncAuth'
import { Frame } from '../src/server/pixels'
import { TestViewer } from './testViewer'

const PASSWORD = 'aB3$xyz9'

function picture (width: number, height: number, pixel: (x: number, y: number) => number): Frame {
    const pixels = new Uint32Array(width * height)
    for (let i = 0; i < pixels.length; i++) {
        pixels[i] = (0xff000000 | pixel(i % width, Math.floor(i / width))) >>> 0
    }
    return { width, height, pixels }
}
const plain = (width = 200, height = 150) => picture(width, height, () => 0x201810)
/** Tiles of one color, of two, of a few and of many colors. */
const mixed = (width = 200, height = 150) => picture(width, height, (x, y) => x < 64 ? 0x332211 : x < 128 ? (x + y) % 2 * 0xffffff : y < 64 ? (x >> 3) * 0x10 : (x * 1237 + y * 7919) % 0xffffff)

describe('a viewer of this screen', () => {
    let server: Server
    let port = 0
    let frame: Frame
    let host: ViewerHost
    let inputs: ViewerInput[]
    let left: string[]
    let viewers: Viewer[]
    const open: TestViewer[] = []

    beforeEach(async () => {
        frame = mixed()
        inputs = []
        const gone: string[] = left = [] // of this test: the last one's viewers may still be leaving
        viewers = []
        host = {
            password: () => PASSWORD,
            attempts: new LoginAttempts(),
            approve: async () => true,
            screen: async () => frame,
            name: 'switch-1 – café',
            jpeg: async (_frame, rect) => Buffer.alloc(20000, `${rect.x},${rect.y} `),
            input: (_viewer, input) => inputs.push(input),
            joined: viewer => viewers.push(viewer),
            left: (_viewer, reason) => gone.push(reason),
        }
        server = createServer(socket => new Viewer(socket, host))
        await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
        port = (server.address() as AddressInfo).port
    })

    afterEach(async () => {
        open.splice(0).forEach(x => x.socket.destroy())
        await new Promise(resolve => { server.close(resolve) })
    })

    const viewer = () => {
        const one = new TestViewer(port)
        open.push(one)
        return one
    }
    const joined = async (...encodings: number[]) => {
        const one = viewer()
        expect(await one.login(PASSWORD)).toBe('')
        await one.start()
        one.encodings(...encodings)
        return one
    }

    it.each(['003.003', '003.007', '003.008', '003.889'])('lets in who knows the password (viewer version %s)', async version => {
        const one = viewer()
        expect(await one.login(PASSWORD, version)).toBe('')
        await one.start()
        expect([one.width, one.height, one.name]).toEqual([200, 150, 'switch-1 – café'])
        expect(viewers[0].address).toBe('127.0.0.1')
    })

    it.each(['003.003', '003.007', '003.008'])('sends away who doesn\'t (viewer version %s)', async version => {
        const one = viewer()
        expect(await one.login('aB3$xyz8', version)).toBe(version === '003.008' ? 'Wrong password.' : 'refused')
        await one.closed
        expect(left).toEqual(['gave a wrong password'])
        expect(viewers).toEqual([])
    })

    it('makes an address wait after wrong passwords, also with the right one', async () => {
        for (let i = 0; i < 4; i++) {
            const one = viewer()
            await one.login('wrong123')
            await one.closed
        }
        for (const version of ['003.003', '003.008']) {
            expect(await viewer().login(PASSWORD, version)).toMatch(/^Too many wrong passwords. Try again in 1\d seconds.$/)
        }
    })

    it('gives no more tries to someone who logs in several times at once', async () => {
        const all = Array.from({ length: 8 }, viewer)
        for (const one of all) {
            await one.reader.read(12)
            one.socket.write('RFB 003.008\n')
            await one.reader.read(2)
            one.socket.write(Buffer.from([2]))
            await one.reader.read(16)
        }
        all.forEach(one => one.socket.write(Buffer.alloc(16)))
        await Promise.all(all.map(x => x.closed))
        expect(left.filter(x => x === 'gave a wrong password')).toHaveLength(4)
        expect(left.filter(x => x === 'has to wait after wrong passwords')).toHaveLength(4)
    })

    it('lets nobody in without a password set', async () => {
        host.password = () => ''
        expect(await viewer().login('')).toBe('This screen has no password yet.')
    })

    it('doesn\'t offer a login without the password, and doesn\'t accept one', async () => {
        const one = viewer()
        await one.reader.read(12)
        one.socket.write('RFB 003.008\n')
        await one.reader.read(2)
        one.socket.write(Buffer.from([1]))
        await one.closed
        expect(left).toEqual(['wanted to log in without the password'])
    })

    it('shows nothing until the person at the computer agrees', async () => {
        let answer: (yes: boolean) => void = () => undefined
        host.approve = () => new Promise(resolve => { answer = resolve })
        const one = viewer()
        let result: string | null = null
        const login = one.login(PASSWORD).then(x => { result = x })
        await new Promise(resolve => { setTimeout(resolve, 100) })
        expect(result).toBeNull()
        answer(false)
        await login
        expect(result).toBe('The person at this computer didn\'t allow it.')
        await one.closed
        expect(viewers).toEqual([])
    })

    it.each([['compressed', 16], ['raw', 0]])('sends the screen as it is (%s)', async (_name, encoding) => {
        const one = await joined(encoding)
        one.ask(false)
        await one.update()
        expect(one.picture).toEqual(frame.pixels)
        expect(new Set(one.seen)).toEqual(new Set([encoding]))
    })

    it('then only sends what changed, when something did', async () => {
        const one = await joined(16)
        one.ask(false)
        await one.update()
        one.seen = []
        one.ask(true)
        viewers[0].show({ ...frame, pixels: frame.pixels.slice() }) // the same again
        await new Promise(resolve => { setTimeout(resolve, 50) })
        expect(one.reader.pending).toBe(0)
        const pixels = frame.pixels.slice()
        pixels[70 * 200 + 130] = 0xff123456
        frame = { ...frame, pixels }
        viewers[0].show(frame)
        await one.update()
        expect(one.seen).toEqual([16])
        expect(one.picture).toEqual(pixels)
        // Not asked again: nothing comes, and the next question gets the newest picture.
        for (const value of [1, 2, 3]) {
            frame = { ...frame, pixels: frame.pixels.slice().fill((0xff000000 | value) >>> 0) }
            viewers[0].show(frame)
        }
        one.ask(true)
        await one.update()
        expect(one.picture).toEqual(frame.pixels)
    })

    it('sends photos as JPEG to viewers that take it, and text without loss', async () => {
        const one = await joined(7, 16, -26)
        one.ask(false)
        await one.update()
        expect(one.jpegs.map(({ x, y, width, height }) => [x, y, width, height])).toEqual([[128, 64, 64, 64], [128, 128, 64, 22]])
        expect(one.jpegs[0].data.length).toBe(20000)
        expect(one.picture[10 * 200 + 70]).toBe(frame.pixels[10 * 200 + 70])
    })

    it('keeps the colors of a picture that is on its way when the viewer asks for others', async () => {
        frame = picture(200, 150, (x, y) => x < 64 && y < 64 ? (x * 1237 + y * 7919) % 0xffffff : 0x123456)
        let done: () => void = () => undefined
        host.jpeg = () => new Promise(resolve => { done = () => resolve(Buffer.alloc(100)) })
        const one = await joined(7, -26)
        one.ask(false)
        // 16 bits for each dot, then a key to know that it was read.
        one.socket.write(Buffer.from([0, 0, 0, 0, 16, 16, 0, 1, 0, 31, 0, 63, 0, 31, 11, 5, 0, 0, 0, 0]))
        one.socket.write(Buffer.from([4, 1, 0, 0, 0, 0, 0, 97]))
        while (!inputs.length) {
            await new Promise(resolve => { setTimeout(resolve, 5) })
        }
        done()
        await one.update()
        expect(one.jpegs).toHaveLength(1)
        expect(one.picture[149 * 200 + 199]).toBe(0xff123456)
        expect(one.reader.pending).toBe(0)
    })

    it('keeps JPEG away from viewers that didn\'t name a quality', async () => {
        const one = await joined(7, 16)
        one.ask(false)
        await one.update()
        expect(one.jpegs).toEqual([])
        expect(one.picture).toEqual(frame.pixels)
    })

    it('follows a new screen size', async () => {
        const one = await joined(16, -223)
        one.ask(false)
        await one.update()
        frame = plain(320, 100)
        one.ask(true)
        viewers[0].show(frame)
        await one.update()
        expect([one.width, one.height]).toEqual([320, 100])
        one.ask(false)
        await one.update()
        expect(one.picture).toEqual(frame.pixels)
    })

    it('shows the part that fits to viewers that can\'t follow', async () => {
        const one = await joined(16)
        one.ask(false)
        await one.update()
        viewers[0].show(plain(320, 100))
        one.ask(true)
        await one.update()
        expect(one.picture[99 * 200 + 199]).toBe(0xff201810)
        expect(one.picture[100 * 200]).toBe(0xff000000)
    })

    it('hands on keys, the pointer and the clipboard', async () => {
        const one = await joined(16)
        one.socket.write(Buffer.from([4, 1, 0, 0, 0, 0, 0xff, 0x0d, 5, 1, 0, 10, 0xff, 0xff, 6, 0, 0, 0, 0, 0, 0, 2, 0x68, 0xe9]))
        while (inputs.length < 3) {
            await new Promise(resolve => { setTimeout(resolve, 5) })
        }
        expect(inputs).toEqual([
            { type: 'key', keysym: 0xff0d, down: true },
            { type: 'pointer', buttons: 1, x: 10, y: 149 },
            { type: 'clipboard', text: 'hé' },
        ])
        viewers[0].sendClipboard('a\r\nb – é')
        await one.update()
        expect(Buffer.from(one.clipboard[0]).toString()).toBe('a\nb ? \ufffd')
    })

    it.each([
        ['an unknown message', [99]],
        ['colors nobody has', [0, 0, 0, 0, 13, 13, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
        ['a clipboard without end', [6, 0, 0, 0, 0x7f, 0xff, 0xff, 0xff]],
    ])('ends with %s', async (_name, bytes) => {
        const one = await joined(16)
        one.socket.write(Buffer.from(bytes))
        await one.closed
        expect(left).toHaveLength(1)
    })

    it('ends when someone floods it', async () => {
        const one = viewer()
        one.socket.write(Buffer.alloc(3 * 1024 * 1024))
        await one.closed
        expect(left).toHaveLength(1)
        expect(viewers).toEqual([])
    })
})
