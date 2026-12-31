import { createServer, Server } from 'net'
import type { AddressInfo } from 'net'
import { Subject } from 'rxjs'
import { connectDirectly, describeNetworkError } from '../src/client/byteLink'
import { LinkChannel } from '../src/client/linkChannel'
import { describeEnd } from '../src/client/vncClient'

const bytes = (...x: number[]) => Uint8Array.from(x)
const setup = () => {
    const data$ = new Subject<Uint8Array>()
    const closed$ = new Subject<string | undefined>()
    const written: number[][] = []
    const close = jest.fn()
    const channel = new LinkChannel({ data$, closed$, write: x => written.push([...x]), close })
    const got: number[][] = []
    const listen = () => { channel.onmessage = ({ data }) => got.push([...new Uint8Array(data)]) }
    return { data$, closed$, written, close, channel, got, listen }
}

describe('the connection as noVNC sees it', () => {
    it('has what noVNC looks for on the object itself', () => {
        const { channel } = setup()
        const has = [...Object.keys(channel), ...Object.getOwnPropertyNames(Object.getPrototypeOf(channel))]
        expect(has).toEqual(expect.arrayContaining(['send', 'close', 'binaryType', 'onerror', 'onmessage', 'onopen', 'protocol', 'readyState']))
        expect(channel.readyState).toBe('open')
    })

    it('keeps what the server says before anyone listens, in order', () => {
        const { data$, channel, got, listen } = setup()
        data$.next(bytes(1))
        data$.next(bytes(2))
        listen()
        channel.deliverEarly()
        data$.next(bytes(3))
        expect(got).toEqual([[1], [2], [3]])
    })

    it('copies in both directions: both sides use their memory again', () => {
        const { data$, channel, got, listen, written } = setup()
        listen()
        const incoming = bytes(9, 1, 2, 9).subarray(1, 3)
        data$.next(incoming)
        incoming.fill(0)
        const outgoing = bytes(4, 5)
        channel.send(outgoing)
        outgoing.fill(0)
        expect(got).toEqual([[1, 2]])
        expect(written).toEqual([[4, 5]])
    })

    it('ends once, with the reason of the network', async () => {
        const { closed$, channel, written } = setup()
        const onclose = channel.onclose = jest.fn()
        closed$.next('gone')
        channel.close()
        channel.send(bytes(1))
        await Promise.resolve()
        expect(onclose).toHaveBeenCalledTimes(1)
        expect(channel.reason).toBe('gone')
        expect(written).toEqual([])
    })
})

describe('a direct connection', () => {
    let server: Server
    beforeEach(async () => {
        server = createServer(socket => { socket.on('error', () => undefined); socket.write('hello'); socket.on('data', x => socket.end(x)) })
        await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
    })
    afterEach(() => { server.close() })

    it('carries bytes and tells when it ends', async () => {
        const link = await connectDirectly('127.0.0.1', (server.address() as AddressInfo).port)
        let got = ''
        link.data$.subscribe(x => { got += Buffer.from(x).toString() })
        const ended = new Promise(resolve => { link.closed$.subscribe(resolve) })
        link.write(Buffer.from(' there'))
        expect(await ended).toBeUndefined()
        expect(got).toBe('hello there')
    })

    it('says in plain words why there is none', async () => {
        const { port } = server.address() as AddressInfo
        await new Promise(resolve => { server.close(resolve) })
        await expect(connectDirectly('127.0.0.1', port)).rejects.toThrow(`Nothing answers at 127.0.0.1:${port}.`)
        expect(describeNetworkError(Object.assign(new Error(), { code: 'ENOTFOUND' }), 'server-1', 5900)).toBe('There is no computer named server-1. Check the address.')
        expect(describeNetworkError(new Error('something else'), 'server-1', 5900)).toBe('something else')
    })
})

describe('the end of a connection', () => {
    it.each([
        [true, 'Wrong password.', false, 'The other computer refused the login: Wrong password.'],
        [true, undefined, false, 'The other computer refused the login. Check the password.'],
        [false, 'Nothing', true, 'The connection was lost: Nothing'],
        [false, 'Unsupported security types (types: 18)', false, /such as TLS/],
        [false, 'Invalid server version SSH-2.0-Op', false, /isn't a VNC server/],
        [false, undefined, false, /before its screen came/],
    ])('is explained (login failed: %s, reason: %s, was connected: %s)', (loginFailed, reason, wasConnected, text) => {
        expect(describeEnd(loginFailed, reason, wasConnected)).toEqual(typeof text === 'string' ? text : expect.stringMatching(text))
    })
})
