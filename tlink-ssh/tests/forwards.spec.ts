import { connect, createServer, Server, Socket } from 'net'
import { PortForwardType } from '../src/api/interfaces'
import { ForwardedPort } from '../src/session/forwards'

function forward (port: number, type = PortForwardType.Local): ForwardedPort {
    return Object.assign(new ForwardedPort(), {
        type, host: '127.0.0.1', port, targetAddress: '10.0.0.5', targetPort: 8080, description: 'test',
    })
}

/** A port that's free right now. */
async function freePort (): Promise<number> {
    const server = createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    await new Promise(resolve => server.close(resolve))
    return port
}

/** Connect and resolve with the data received and whether the socket was closed. */
function dial (port: number, send?: string): Promise<{ data: string, closed: boolean }> {
    return new Promise((resolve, reject) => {
        let data = ''
        const socket: Socket = connect(port, '127.0.0.1', () => send && socket.write(send))
        socket.on('data', chunk => {
            data += chunk.toString()
            socket.end()
        })
        socket.on('close', () => resolve({ data, closed: true }))
        socket.on('error', reject)
    })
}

describe('ForwardedPort (local listener)', () => {
    const opened: ForwardedPort[] = []
    afterEach(() => opened.splice(0).forEach(fw => fw.stopLocalListener()))

    it('hands each connection, with its target, to the callback', async () => {
        const fw = forward(await freePort())
        opened.push(fw)
        const seen: { targetAddress: string, targetPort: number }[] = []
        await fw.startLocalListener((accept, _reject, _srcAddr, _srcPort, targetAddress, targetPort) => {
            seen.push({ targetAddress, targetPort })
            const socket = accept()
            socket.on('data', chunk => socket.write(`echo:${chunk.toString()}`))
        })

        const reply = await dial(fw.port, 'hi')

        expect(reply.data).toBe('echo:hi')
        expect(seen).toEqual([{ targetAddress: '10.0.0.5', targetPort: 8080 }])
    })

    it('reject() closes the connection (e.g. the server refused the channel)', async () => {
        const fw = forward(await freePort())
        opened.push(fw)
        await fw.startLocalListener((_accept, reject) => reject())

        expect(await dial(fw.port)).toEqual({ data: '', closed: true })
    })

    it('a port already in use fails to start, with EADDRINUSE', async () => {
        const port = await freePort()
        const busy: Server = createServer()
        await new Promise<void>(resolve => busy.listen(port, '127.0.0.1', resolve))
        try {
            await expect(forward(port).startLocalListener(() => undefined)).rejects.toMatchObject({ code: 'EADDRINUSE' })
        } finally {
            await new Promise(resolve => busy.close(resolve))
        }
    })

    it('stopping frees the port at once, so a replacement forward can take it', async () => {
        const port = await freePort()
        const old = forward(port)
        await old.startLocalListener(() => undefined)
        old.stopLocalListener()

        const replacement = forward(port)
        opened.push(replacement)
        await expect(replacement.startLocalListener(() => undefined)).resolves.toBeUndefined()
    })

    it('a remote forward has no local listener', async () => {
        await expect(forward(1, PortForwardType.Remote).startLocalListener(() => undefined)).rejects.toThrow('Invalid forward type')
    })
})

describe('ForwardedPort.toString', () => {
    it('reads like the SSH tab shows it', () => {
        expect(forward(18080).toString()).toBe('(local) 127.0.0.1:18080 → (remote) 10.0.0.5:8080')
        expect(forward(2222, PortForwardType.Remote).toString()).toBe('(remote) 127.0.0.1:2222 → (local) 10.0.0.5:8080')
        expect(forward(1080, PortForwardType.Dynamic).toString()).toBe('(dynamic) 127.0.0.1:1080')
    })
})
