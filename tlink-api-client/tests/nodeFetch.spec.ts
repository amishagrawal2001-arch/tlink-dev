import { execFileSync } from 'child_process'
import * as fs from 'fs'
import * as http from 'http'
import * as https from 'https'
import * as net from 'net'
import * as os from 'os'
import * as path from 'path'
import { nodeFetch } from '../src/services/nodeFetch'
import { listen, startServer, stop } from './fakes'

/** What a promise came to within the time, or 'nothing'. */
async function outcome (promise: Promise<any>, ms = 1500): Promise<any> {
    let timer: any
    const nothing = new Promise(resolve => { timer = setTimeout(() => resolve('nothing'), ms) })
    const result = await Promise.race([promise.catch((e: Error) => e.message), nothing])
    clearTimeout(timer)
    return result
}

describe('a proxy', () => {
    let folder: string
    let server: https.Server
    let proxy: http.Server
    let url: string
    let proxyUrl: string
    let connects: http.IncomingMessage[]
    /** Local ports the proxy connected to the server from. */
    let proxyPorts: number[]

    beforeAll(async () => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'api-client-'))
        execFileSync('openssl', [
            'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
            '-addext', 'subjectAltName=IP:127.0.0.1',
            '-keyout', path.join(folder, 'key.pem'), '-out', path.join(folder, 'cert.pem'),
        ], { stdio: 'ignore' })
        server = https.createServer({
            key: fs.readFileSync(path.join(folder, 'key.pem')),
            cert: fs.readFileSync(path.join(folder, 'cert.pem')),
        }, (req, res) => {
            const chunks: Buffer[] = []
            req.on('data', c => chunks.push(c))
            req.on('end', () => {
                res.setHeader('Content-Type', 'application/json')
                res.end(JSON.stringify({
                    viaProxy: proxyPorts.includes(req.socket.remotePort!), url: req.url, body: Buffer.concat(chunks).toString(),
                }))
            })
        })
        url = `https://127.0.0.1:${await listen(server)}/x?y=1`
        proxy = http.createServer()
        proxy.on('connect', (req, socket) => {
            connects.push(req)
            const [host, port] = req.url!.split(':')
            const upstream = net.connect(Number(port), host, () => {
                proxyPorts.push(upstream.localPort!)
                socket.write('HTTP/1.1 200 Connection established\r\n\r\n')
                upstream.pipe(socket)
                socket.pipe(upstream)
            })
            upstream.on('error', () => socket.destroy())
            socket.on('error', () => upstream.destroy())
        })
        proxyUrl = `http://me:p%40ss@127.0.0.1:${await listen(proxy)}`
    })
    beforeEach(() => {
        connects = []
        proxyPorts = []
    })
    afterAll(async () => {
        await Promise.all([stop(server), stop(proxy)])
        fs.rmSync(folder, { recursive: true })
    })

    it('carries an https request, with the server\'s certificate still checked', async () => {
        const tls = { caPath: path.join(folder, 'cert.pem') }
        const answer = await nodeFetch(url, { method: 'POST', headers: {}, body: 'hello', proxy: proxyUrl, tls })
        expect(JSON.parse(Buffer.from(answer.body).toString())).toEqual({ viaProxy: true, url: '/x?y=1', body: 'hello' })
        expect(connects).toHaveLength(1)
        expect(connects[0].headers['proxy-authorization']).toBe('Basic ' + Buffer.from('me:p@ss').toString('base64'))

        // Without the CA the certificate isn't trusted.
        expect(await outcome(nodeFetch(url, { method: 'GET', headers: {}, proxy: proxyUrl }))).toMatch(/self.signed/)
        const ignoring = await nodeFetch(url, { method: 'GET', headers: {}, proxy: proxyUrl, tls: { rejectUnauthorized: false } })
        expect(JSON.parse(Buffer.from(ignoring.body).toString()).viaProxy).toBe(true)
    })

    it('carries a plain http request', async () => {
        const seen: string[] = []
        const forward = http.createServer((req, res) => {
            seen.push(req.url!, req.headers.host!)
            res.end('ok')
        })
        const port = await listen(forward)
        const answer = await nodeFetch('http://api.test/a?b=1', { method: 'GET', headers: {}, proxy: `http://127.0.0.1:${port}` })
        expect(Buffer.from(answer.body).toString()).toBe('ok')
        expect(seen).toEqual(['http://api.test/a?b=1', 'api.test'])
        await stop(forward)
    })

    it('that never answers can be cancelled', async () => {
        const silent = net.createServer(s => { s.on('error', () => null) })
        const port = await listen(silent)
        const controller = new AbortController()
        const sent = nodeFetch(url, { method: 'GET', headers: {}, proxy: `http://127.0.0.1:${port}`, signal: controller.signal })
        setTimeout(() => controller.abort(), 100)
        expect(await outcome(sent)).toBe('Request cancelled')
        await stop(silent)
    })

    it('that hangs up or refuses is an error', async () => {
        const closing = net.createServer(s => s.on('error', () => null).end())
        const port = await listen(closing)
        expect(await outcome(nodeFetch(url, { method: 'GET', headers: {}, proxy: `http://127.0.0.1:${port}` }))).toMatch(`Proxy 127.0.0.1:${port}: `)
        await stop(closing)

        const refusing = http.createServer().on('connect', (_, s) => s.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n'))
        const refusingPort = await listen(refusing)
        expect(await outcome(nodeFetch(url, { method: 'GET', headers: {}, proxy: `http://127.0.0.1:${refusingPort}` })))
            .toBe('Proxy CONNECT failed: 407 Proxy Authentication Required')
        await stop(refusing)
    })

    it('has to be an address', async () => {
        for (const wrong of ['corp:3128', 'socks5://corp:1080']) {
            expect(await outcome(nodeFetch(url, { method: 'GET', headers: {}, proxy: wrong }))).toMatch('The proxy has to be an address')
        }
    })
})

it('stops a response that is over the limit', async () => {
    const mb = Buffer.alloc(1024 * 1024, 'x')
    const server = await startServer((_, res) => {
        res.on('error', () => null)
        let sent = 0
        const more = () => {
            while (sent < 101) {
                sent++
                if (!res.write(mb)) {
                    res.once('drain', more)
                    return
                }
            }
            res.end()
        }
        more()
    })
    const answer = await nodeFetch(server.url, { method: 'GET', headers: {}, tls: { rejectUnauthorized: false } })
    expect(answer).toMatchObject({ status: 200, tooLarge: true })
    expect(answer.body).toHaveLength(0)
    await server.close()
}, 20_000)
