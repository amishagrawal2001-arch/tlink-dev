import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { FakeWindow, request, startServer, TestServer } from './fakes'

/** Sends a request over Node's http instead of the app's main process. */
const NODE_PATH = { tls: { rejectUnauthorized: false } }

describe('sending', () => {
    let server: TestServer
    let folder: string
    beforeAll(async () => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'api-client-'))
        fs.writeFileSync(path.join(folder, 'up.txt'), 'file content')
        server = await startServer((req, res) => {
            if (req.url === '/silent') {return}
            if (req.url === '/large') {
                res.on('error', () => null)
                for (let i = 0; i < 101; i++) {
                    res.write(Buffer.alloc(1024 * 1024, 'x'))
                }
            }
            res.end('ok')
        })
    })
    afterAll(async () => {
        await server.close()
        fs.rmSync(folder, { recursive: true })
    })

    for (const [name, extra] of [['main process', {}], ['Node', NODE_PATH]] as const) {
        it(`sends the form data (${name})`, async () => {
            const answer = await new FakeWindow().http.execute(request({
                url: server.url,
                method: 'POST',
                bodyType: 'form-data',
                formData: [
                    { key: 'note', value: 'hi', kind: 'text', enabled: true },
                    { key: 'doc', value: '', filePath: path.join(folder, 'up.txt'), kind: 'file', enabled: true },
                ],
                ...extra,
            }))
            expect(answer).toMatchObject({ status: 200, body: 'ok' })
            const got = server.received[server.received.length - 1]
            const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(got.headers['content-type']!)?.[1]
            expect(got.body.toString()).toContain(`--${boundary}\r\n`)
            expect(got.body.toString()).toContain('name="note"\r\n\r\nhi')
            expect(got.body.toString()).toMatch(/name="doc"; filename="up.txt"[^]*file content/)
        })

        it(`sends form data with its own boundary, whatever Content-Type was typed (${name})`, async () => {
            await new FakeWindow().http.execute(request({
                url: server.url,
                method: 'POST',
                bodyType: 'form-data',
                headers: [{ key: 'content-type', value: 'multipart/form-data; boundary=old', enabled: true }],
                formData: [{ key: 'note', value: 'hi', kind: 'text', enabled: true }],
                ...extra,
            }))
            const got = server.received[server.received.length - 1]
            expect(got.headers['content-type']).toMatch(/^multipart\/form-data; boundary=(?!old)/)
        })

        it(`says whether the time was up or the user cancelled (${name})`, async () => {
            const { http } = new FakeWindow()
            const late = await http.execute(request({ url: `${server.url}/silent`, timeout: 100, ...extra }))
            expect(late).toMatchObject({ status: 0, statusText: 'Timed out', error: 'No complete answer within 0.1 s' })
            const controller = new AbortController()
            setTimeout(() => controller.abort(), 100)
            const cancelled = await http.executeWithSignal(request({ url: `${server.url}/silent`, ...extra }), controller).promise
            expect(cancelled).toMatchObject({ status: 0, statusText: 'Cancelled', error: 'Request cancelled' })
        })

        it(`doesn't load a response that is over the limit (${name})`, async () => {
            const answer = await new FakeWindow().http.execute(request({ url: `${server.url}/large`, ...extra }))
            expect(answer.status).toBe(200)
            expect(answer.body).toBe('')
            expect(answer.error).toContain('larger than 100')
        }, 20_000)
    }
})
