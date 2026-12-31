import * as http from 'http'
import * as zlib from 'zlib'
import { CollectorSample } from '../src/api/interfaces'
import {
    MAX_WRITE_BYTES,
    influxSamplePath,
    parseFieldValue,
    parseLine,
    parseLineProtocol,
    pointsToSamples,
    precisionToNs,
    startInfluxListener,
    writeAllowed,
} from '../src/services/influxLineProtocol'
import { compileFilter } from '../src/services/metricFilter'
import { CollectorHandle } from '../src/services/source'

describe('parseLine', () => {
    it('reads a measurement, tags, fields and a timestamp', () => {
        expect(parseLine('cpu,cpu=cpu0,host=mac usage_idle=97.2,usage_user=1.3 1700000000000000000')).toEqual({
            measurement: 'cpu',
            tags: { cpu: 'cpu0', host: 'mac' },
            fields: { usage_idle: 97.2, usage_user: 1.3 },
            timestampNs: 1700000000000000000,
        })
    })

    it('reads a line without tags or timestamp', () => {
        expect(parseLine('uptime value=42i')).toEqual({ measurement: 'uptime', tags: {}, fields: { value: 42 } })
    })

    it('undoes escapes in names, tags and string values', () => {
        expect(parseLine('disk\\ io,path=/Volumes/My\\ Disk,dev=a\\,b used\\=pct=3,label="say \\"hi\\" \\\\ ok" 1')).toEqual({
            measurement: 'disk io',
            tags: { path: '/Volumes/My Disk', dev: 'a,b' },
            fields: { 'used=pct': 3, label: 'say "hi" \\ ok' },
            timestampNs: 1,
        })
    })

    it('keeps spaces and commas inside string field values', () => {
        expect(parseLine('log msg="a, b c",level="warn" 5')).toEqual({
            measurement: 'log', tags: {}, fields: { msg: 'a, b c', level: 'warn' }, timestampNs: 5,
        })
    })

    it('scales the timestamp by the precision', () => {
        expect(parseLine('m v=1 1700000000', 1e9)).toMatchObject({ timestampNs: 1700000000 * 1e9 })
    })

    it('says why a line is invalid', () => {
        expect(parseLine('cpu')).toEqual({ error: 'missing fields' })
        expect(parseLine('cpu,host usage=1')).toEqual({ error: 'bad tag "host"' })
        expect(parseLine('cpu usage=abc')).toEqual({ error: 'bad field value "usage=abc"' })
        expect(parseLine('cpu usage=1 tomorrow')).toEqual({ error: 'bad timestamp "tomorrow"' })
    })
})

describe('parseFieldValue', () => {
    it('reads every line-protocol value type', () => {
        expect(parseFieldValue('1.5')).toBe(1.5)
        expect(parseFieldValue('-2e3')).toBe(-2000)
        expect(parseFieldValue('12i')).toBe(12)
        expect(parseFieldValue('-12i')).toBe(-12)
        expect(parseFieldValue('12u')).toBe(12)
        expect(parseFieldValue('"text"')).toBe('text')
        expect(parseFieldValue('T')).toBe(true)
        expect(parseFieldValue('false')).toBe(false)
    })

    it('refuses what InfluxDB refuses', () => {
        expect(parseFieldValue('NaN')).toBeNull()
        expect(parseFieldValue('-12u')).toBeNull()
        expect(parseFieldValue('"')).toBeNull()
        expect(parseFieldValue('yes')).toBeNull()
    })
})

describe('parseLineProtocol', () => {
    it('skips comments and blank lines, counts bad lines and keeps the rest', () => {
        const body = '# comment\r\ncpu usage=1 1\r\n\r\nbroken line\nmem used=2i 2\n'
        const parsed = parseLineProtocol(body)
        expect(parsed.points.map(p => p.measurement)).toEqual(['cpu', 'mem'])
        expect(parsed.badLines).toBe(1)
        expect(parsed.firstError).toBe('bad field "line" in: broken line')
    })
})

describe('precisionToNs', () => {
    it('knows the v1 and v2 precisions', () => {
        expect(precisionToNs(undefined)).toBe(1)
        expect(precisionToNs('ns')).toBe(1)
        expect(precisionToNs('u')).toBe(1e3)
        expect(precisionToNs('ms')).toBe(1e6)
        expect(precisionToNs('s')).toBe(1e9)
        expect(precisionToNs('h')).toBe(3600e9)
        expect(precisionToNs('days')).toBeNull()
    })
})

describe('samples', () => {
    const point = { measurement: 'disk', tags: { path: '/', device: 'disk1' }, fields: { used_percent: 61.5, inodes_free: 100 }, timestampNs: 7 }

    it('paths are measurement, sorted tag selectors, then the field', () => {
        expect(influxSamplePath(point, 'used_percent')).toBe('/influx/disk[device=disk1][path=/]/used_percent')
    })

    it('one sample per field, received time when the line had none', () => {
        const samples = pointsToSamples([point, { measurement: 'up', tags: {}, fields: { value: true } }], { receivedNs: 99, target: 'lab', filter: null })
        expect(samples).toEqual([
            { timestampNs: 7, path: '/influx/disk[device=disk1][path=/]/used_percent', value: 61.5, kind: 'update', target: 'lab' },
            { timestampNs: 7, path: '/influx/disk[device=disk1][path=/]/inodes_free', value: 100, kind: 'update', target: 'lab' },
            { timestampNs: 99, path: '/influx/up/value', value: true, kind: 'update', target: 'lab' },
        ])
    })

    it('the filter matches the measurement or measurement_field', () => {
        expect(pointsToSamples([point], { receivedNs: 0, target: 'lab', filter: compileFilter('^disk$') }).length).toBe(2)
        expect(pointsToSamples([point], { receivedNs: 0, target: 'lab', filter: compileFilter('disk_used') }).map(s => s.path)).toEqual(['/influx/disk[device=disk1][path=/]/used_percent'])
        expect(pointsToSamples([point], { receivedNs: 0, target: 'lab', filter: compileFilter('^cpu') }).length).toBe(0)
    })
})

describe('writeAllowed', () => {
    const none = new URLSearchParams()
    const basic = (user: string, pass: string): string => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`

    it('lets anything in without a token', () => {
        expect(writeAllowed(undefined, none, null)).toBe(true)
        expect(writeAllowed(undefined, none, '')).toBe(true)
    })

    it('takes the token the ways InfluxDB clients send it', () => {
        expect(writeAllowed('Token s3cret', none, 's3cret')).toBe(true)
        expect(writeAllowed('Bearer s3cret', none, 's3cret')).toBe(true)
        expect(writeAllowed(basic('telegraf', 's3cret'), none, 's3cret')).toBe(true)
        expect(writeAllowed(undefined, new URLSearchParams('u=telegraf&p=s3cret'), 's3cret')).toBe(true)
    })

    it('refuses a missing or wrong token', () => {
        expect(writeAllowed('Token s3cre', none, 's3cret')).toBe(false)
        expect(writeAllowed('Token s3cret-and-more', none, 's3cret')).toBe(false)
        expect(writeAllowed('s3cret', none, 's3cret')).toBe(false)
        expect(writeAllowed(undefined, none, 's3cret')).toBe(false)
        expect(writeAllowed('Token nope', none, 's3cret')).toBe(false)
        expect(writeAllowed(basic('s3cret', 'nope'), none, 's3cret')).toBe(false)
        expect(writeAllowed('Digest s3cret', none, 's3cret')).toBe(false)
    })
})

describe('startInfluxListener', () => {
    let listener: CollectorHandle | null = null
    let port = 0
    const samples: CollectorSample[] = []
    const errors: string[] = []

    const start = async (token: string | null = null): Promise<void> => {
        samples.length = 0
        errors.length = 0
        listener = startInfluxListener({ host: '127.0.0.1', port: 0, token, filter: null, target: 'lab', nowNs: () => 5 })
        listener.on('sample', (s: CollectorSample) => samples.push(s))
        listener.on('error', (e: Error) => errors.push(e.message))
        port = await new Promise<number>(resolve => listener!.once('listening', resolve))
    }

    const request = (method: string, path: string, body = '', headers: Record<string, string> = {}, raw?: Buffer): Promise<{ status: number, body: string }> => new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path, headers }, res => {
            let text = ''
            res.on('data', chunk => { text += chunk })
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }))
        })
        req.on('error', reject)
        req.end(raw ?? body)
    })

    afterEach(() => {
        listener?.stop()
        listener = null
    })

    it('takes a v1 write with a precision', async () => {
        await start()
        const res = await request('POST', '/write?db=telegraf&precision=s', 'cpu,host=mac usage_idle=97 1700000000\nmem used=5i\n')
        expect(res.status).toBe(204)
        expect(samples).toEqual([
            { timestampNs: 1700000000 * 1e9, path: '/influx/cpu[host=mac]/usage_idle', value: 97, kind: 'update', target: 'lab' },
            { timestampNs: 5, path: '/influx/mem/used', value: 5, kind: 'update', target: 'lab' },
        ])
    })

    it('takes a gzipped v2 write', async () => {
        await start()
        const res = await request('POST', '/api/v2/write?org=o&bucket=b', '', { 'content-encoding': 'gzip' }, zlib.gzipSync('net,interface=en0 bytes_recv=10i 1\n'))
        expect(res.status).toBe(204)
        expect(samples.map(s => s.path)).toEqual(['/influx/net[interface=en0]/bytes_recv'])
    })

    it('answers ping, health and Telegraf\'s create-database query without storing anything', async () => {
        await start()
        expect((await request('GET', '/ping')).status).toBe(204)
        expect((await request('GET', '/health')).status).toBe(200)
        const query = await request('POST', '/query', 'q=CREATE DATABASE "telegraf"', { 'content-type': 'application/x-www-form-urlencoded' })
        expect(query.status).toBe(200)
        expect(JSON.parse(query.body)).toEqual({ results: [{ statement_id: 0 }] })
        expect(samples).toEqual([])
    })

    it('needs the token when one is set', async () => {
        await start('s3cret')
        expect((await request('POST', '/write', 'm v=1')).status).toBe(401)
        expect(samples).toEqual([])
        expect((await request('POST', '/write', 'm v=1', { authorization: 'Token s3cret' })).status).toBe(204)
        expect(samples.length).toBe(1)
    })

    it('keeps good lines, reports bad ones, refuses a body of only bad lines', async () => {
        await start()
        expect((await request('POST', '/write', 'm v=1\nbad\n')).status).toBe(204)
        expect(samples.length).toBe(1)
        expect(errors).toEqual([expect.stringMatching(/^Skipped 1 malformed line from .*: missing fields in: bad$/)])
        const refused = await request('POST', '/write', 'bad\n')
        expect(refused.status).toBe(400)
        expect(JSON.parse(refused.body).error).toBe('unable to parse: missing fields in: bad')
    })

    it('refuses a body over the size cap after decompression', async () => {
        await start()
        const bomb = zlib.gzipSync(Buffer.alloc(MAX_WRITE_BYTES + 1, 'a'))
        const res = await request('POST', '/write', '', { 'content-encoding': 'gzip' }, bomb).catch((e: Error) => ({ status: -1, body: e.message }))
        // Either a 413 or the connection dropped mid-upload; never stored.
        expect([413, -1]).toContain(res.status)
        expect(samples).toEqual([])
    })

    it('refuses an unknown precision, other methods and other paths', async () => {
        await start()
        expect((await request('POST', '/write?precision=days', 'm v=1')).status).toBe(400)
        expect((await request('GET', '/write')).status).toBe(405)
        expect((await request('POST', '/metrics', 'm v=1')).status).toBe(404)
        expect(samples).toEqual([])
    })

    it('says when the port is taken', async () => {
        await start()
        const second = startInfluxListener({ host: '127.0.0.1', port, filter: null, target: 'lab' })
        const message = await new Promise<string>(resolve => second.once('error', (e: Error) => resolve(e.message)))
        second.stop()
        expect(message).toBe(`Can't listen on 127.0.0.1:${port}: port ${port} is already in use`)
    })

    it('stops listening on stop()', async () => {
        await start()
        listener!.stop()
        listener = null
        await expect(request('GET', '/ping')).rejects.toThrow(/ECONNREFUSED/)
    })
})
