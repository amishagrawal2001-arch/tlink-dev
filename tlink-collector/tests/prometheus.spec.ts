import * as http from 'http'
import { AddressInfo } from 'net'
import { CollectorProfile, CollectorSample } from '../src/api'
import { PrometheusCollectorService, metricsUrl, parsePromText } from '../src/services/prometheus.service'
import { CollectorHandle } from '../src/services/source'

jest.mock('@angular/core', () => ({ Injectable: () => (c: unknown) => c }))

const PAGE = `# HELP http_requests_total Requests.
# TYPE http_requests_total counter
http_requests_total{route="/users/[id]",code="200"} 42
# TYPE queue_packets gauge
queue_packets 3
# TYPE rpc_seconds histogram
rpc_seconds_bucket{le="+Inf"} 7
rpc_seconds_sum 1.5
rpc_seconds_count 7
# TYPE bytes_in untyped
bytes_in NaN
no_type_total 1
`

describe('parsePromText', () => {
    it('takes from # TYPE which metrics are counters', () => {
        const counters = Object.fromEntries(parsePromText(PAGE).map(s => [s.name, s.counter]))
        expect(counters).toEqual({
            http_requests_total: true, queue_packets: false, bytes_in: undefined, no_type_total: undefined,
            rpc_seconds_bucket: true, rpc_seconds_sum: true, rpc_seconds_count: true,
        })
    })
})

describe('metricsUrl', () => {
    it('adds http:// where it is missing, and explains what can\'t work', () => {
        expect(metricsUrl('10.0.0.1:9100/metrics').href).toBe('http://10.0.0.1:9100/metrics')
        expect(metricsUrl('localhost:9100/metrics').href).toBe('http://localhost:9100/metrics')
        expect(() => metricsUrl('')).toThrow('Enter the URL')
        expect(() => metricsUrl('ftp://me:secret@host/x')).toThrow('"ftp://host/x" isn\'t the URL')
    })
})

describe('reading a page', () => {
    let server: http.Server
    let handle: CollectorHandle | undefined
    let answer: (req: http.IncomingMessage, res: http.ServerResponse) => void
    const seen: http.IncomingMessage[] = []

    const listen = (host: string) => new Promise<number>(resolve => {
        server = http.createServer((req, res) => {
            seen.push(req)
            answer(req, res)
        })
        server.listen(0, host, () => resolve((server.address() as AddressInfo).port))
    })
    const read = (url: string, options: Partial<CollectorProfile['options']> = {}) => new Promise<{ samples: CollectorSample[], error?: string }>(resolve => {
        const samples: CollectorSample[] = []
        handle = new PrometheusCollectorService().start({ name: 'x', options: { source: 'prometheus', url, scrapeIntervalSec: 1, ...options } } as CollectorProfile)
        handle.on('sample', (s: CollectorSample) => samples.push(s))
        handle.on('good', () => resolve({ samples }))
        handle.on('error', (e: Error) => resolve({ samples, error: e.message }))
    })

    beforeEach(() => {
        seen.length = 0
        answer = (_req, res) => res.end(PAGE)
    })
    afterEach(() => {
        handle?.stop()
        server.closeAllConnections()
        server.close()
    })

    it('works, and labels keep their slashes', async () => {
        const { samples } = await read(`http://127.0.0.1:${await listen('127.0.0.1')}/metrics`)
        expect(samples[0]).toMatchObject({ path: '/prometheus/http_requests_total[code=200][route=/users/[id]]', value: 42, counter: true })
    })

    it('works with an IPv6 address', async () => {
        expect((await read(`http://[::1]:${await listen('::1')}/metrics`)).error).toBeUndefined()
    })

    it('sends the login of the URL, unless the form has one', async () => {
        const port = await listen('127.0.0.1')
        await read(`http://me:p%40ss@127.0.0.1:${port}/metrics`)
        handle?.stop()
        await read(`http://me:p%40ss@127.0.0.1:${port}/metrics`, { username: 'form', password: 'own' })
        expect(seen.map(r => Buffer.from(String(r.headers.authorization).slice(6), 'base64').toString())).toEqual(['me:p@ss', 'form:own'])
    })

    it('says that an answer was cut off instead of taking what came', async () => {
        answer = (_req, res) => {
            res.writeHead(200, { 'content-length': '5000' })
            res.write(PAGE)
            setTimeout(() => res.destroy(), 20)
        }
        const { samples, error } = await read(`http://127.0.0.1:${await listen('127.0.0.1')}/metrics`)
        expect(error).toMatch(/closed in the middle|aborted/)
        expect(samples).toEqual([])
    })

    it('says that a page has no metrics, and that a filter leaves nothing', async () => {
        const port = await listen('127.0.0.1')
        expect((await read(`http://127.0.0.1:${port}/`, { metricFilter: '^nothing$' })).error).toContain('leaves out all 7 metrics')
        handle?.stop()
        answer = (_req, res) => res.end('<html><body>Welcome</body></html>')
        expect((await read(`http://127.0.0.1:${port}/`)).error).toContain('has no metrics')
    })

    it('doesn\'t ask again while an answer is on its way, and stops with it', async () => {
        const port = await listen('127.0.0.1')
        let cut = 0
        answer = (_req, res) => {
            res.on('close', () => cut++)
            res.write('up 1\n')
        }
        const errors: Error[] = []
        handle = new PrometheusCollectorService().start({ name: 'x', options: { source: 'prometheus', url: `127.0.0.1:${port}/metrics`, scrapeIntervalSec: 1 } } as CollectorProfile)
        handle.on('error', e => errors.push(e))
        await new Promise(resolve => setTimeout(resolve, 2300))
        expect(seen).toHaveLength(1)
        handle.stop()
        await new Promise(resolve => setTimeout(resolve, 100))
        expect(cut).toBe(1)
        expect(errors).toEqual([])
    })
})
