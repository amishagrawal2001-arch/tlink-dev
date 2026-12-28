import * as dgram from 'dgram'
import { CollectorSample } from '../src/api/interfaces'
import {
    SnmpDecodeError,
    SnmpValue,
    Tag,
    VarBind,
    compareOids,
    decodeMessage,
    displayValue,
    encodeInteger,
    encodeOid,
    encodeRequest,
    encodeResponse,
} from '../src/services/snmpBer'
import { SnmpSession, SnmpTimeoutError, startSnmpPoller, walkSubtree } from '../src/services/snmpClient'
import { resolveSubtrees, snmpSamplePath } from '../src/services/snmpNames'

const hex = (buf: Buffer): string => buf.toString('hex')

describe('BER encoding', () => {
    it('encodes integers in the fewest two\'s-complement bytes', () => {
        expect(hex(encodeInteger(0))).toBe('020100')
        expect(hex(encodeInteger(127))).toBe('02017f')
        expect(hex(encodeInteger(128))).toBe('02020080')
        expect(hex(encodeInteger(-1))).toBe('0201ff')
        expect(hex(encodeInteger(-129))).toBe('0202ff7f')
        expect(hex(encodeInteger(0x7fffffff))).toBe('02047fffffff')
        expect(hex(encodeInteger(0xffffffff, Tag.Counter32))).toBe('410500ffffffff')
    })

    it('encodes OIDs, including multi-byte arcs', () => {
        expect(hex(encodeOid('1.3.6.1.2.1.1.5.0'))).toBe('06082b06010201010500')
        expect(hex(encodeOid('.1.3.6.1.4.1.2021.10.1.3.1'))).toBe('060b2b060104018f650a010301')
        expect(() => encodeOid('1.3.x')).toThrow('Not a numeric OID')
        expect(() => encodeOid('3.1')).toThrow('Not a valid OID')
    })

    it('encodes a v2c GetRequest the way net-snmp does', () => {
        // snmpget -v2c -c public host SNMPv2-MIB::sysName.0, request id 1
        const packet = encodeRequest({ pduType: Tag.GetRequest, requestId: 1, community: 'public', oids: ['1.3.6.1.2.1.1.5.0'] })
        expect(hex(packet)).toBe('302602010104067075626c6963a01902010102010002010030' + '0e300c06082b060102010105000500')
    })

    it('puts GetBulk\'s counts where error status and index go', () => {
        const decoded = decodeMessage(encodeRequest({ pduType: Tag.GetBulkRequest, requestId: 9, community: 'c', oids: ['1.3.6.1.2.1.2.2'], maxRepetitions: 25 }))
        expect(decoded).toMatchObject({ pduType: Tag.GetBulkRequest, requestId: 9, errorStatus: 0, errorIndex: 25 })
    })
})

describe('BER decoding', () => {
    const values: VarBind[] = [
        { oid: '1.3.6.1.2.1.1.1.0', value: { type: 'OctetString', value: Buffer.from('Lab router') } },
        { oid: '1.3.6.1.2.1.1.2.0', value: { type: 'Oid', value: '1.3.6.1.4.1.8072.3.2.10' } },
        { oid: '1.3.6.1.2.1.1.3.0', value: { type: 'TimeTicks', value: 4294967295 } },
        { oid: '1.3.6.1.2.1.2.2.1.7.1', value: { type: 'Integer', value: -5 } },
        { oid: '1.3.6.1.2.1.2.2.1.10.1', value: { type: 'Counter32', value: 3217652501 } },
        { oid: '1.3.6.1.2.1.2.2.1.5.1', value: { type: 'Gauge32', value: 1000000000 } },
        { oid: '1.3.6.1.2.1.31.1.1.1.6.1', value: { type: 'Counter64', value: 2 ** 40 + 7 } },
        { oid: '1.3.6.1.2.1.4.20.1.1.10.0.0.1', value: { type: 'IpAddress', value: '10.0.0.1' } },
        { oid: '1.3.6.1.2.1.2.2.1.6.5', value: { type: 'OctetString', value: Buffer.from([0x00, 0xa3, 0x26, 0xb1, 0xc0, 0xfc]) } },
        { oid: '1.3.6.1.2.1.99.0', value: { type: 'NoSuchObject', value: null } },
        { oid: '1.3.6.1.2.1.99.1', value: { type: 'EndOfMibView', value: null } },
    ]

    it('round-trips every value type through a response', () => {
        const decoded = decodeMessage(encodeResponse({ community: 'lab', requestId: 77, errorStatus: 0, errorIndex: 0, varbinds: values }))
        expect(decoded).toEqual({ version: 1, community: 'lab', pduType: Tag.Response, requestId: 77, errorStatus: 0, errorIndex: 0, varbinds: values })
    })

    it('decodes long-form lengths', () => {
        const long = { oid: '1.3.6.1.2.1.1.1.0', value: { type: 'OctetString', value: Buffer.alloc(300, 'x') } } as VarBind
        const decoded = decodeMessage(encodeResponse({ community: 'lab', requestId: 1, errorStatus: 0, errorIndex: 0, varbinds: [long] }))
        expect((decoded.varbinds[0].value.value as Buffer).length).toBe(300)
    })

    it('throws on malformed input instead of reading past it', () => {
        const good = encodeResponse({ community: 'lab', requestId: 1, errorStatus: 0, errorIndex: 0, varbinds: values.slice(0, 2) })
        expect(() => decodeMessage(good.subarray(0, good.length - 3))).toThrow(SnmpDecodeError)
        expect(() => decodeMessage(Buffer.from('3084ffffffff', 'hex'))).toThrow('length runs past the end')
        expect(() => decodeMessage(Buffer.from('3080', 'hex'))).toThrow('unsupported length encoding')
        expect(() => decodeMessage(Buffer.from('0201ff', 'hex'))).toThrow('expected message sequence')
        expect(() => decodeMessage(Buffer.from('3003020101', 'hex'))).toThrow(SnmpDecodeError)
        expect(() => decodeMessage(Buffer.alloc(0))).toThrow('truncated element')
    })

    it('fuzz: random bytes never throw anything but SnmpDecodeError', () => {
        const good = encodeResponse({ community: 'lab', requestId: 1, errorStatus: 0, errorIndex: 0, varbinds: values })
        for (let i = 0; i < 2000; i++) {
            const mutated = Buffer.from(good)
            for (let j = 0; j < 4; j++) { mutated[Math.floor(Math.random() * mutated.length)] = Math.floor(Math.random() * 256) }
            try {
                decodeMessage(mutated.subarray(0, Math.floor(Math.random() * mutated.length) + 1))
            } catch (error) {
                expect(error).toBeInstanceOf(SnmpDecodeError)
            }
        }
    })
})

describe('values and OIDs', () => {
    it('shows printable strings as text and binary as hex', () => {
        expect(displayValue({ type: 'OctetString', value: Buffer.from('eth0') })).toBe('eth0')
        expect(displayValue({ type: 'OctetString', value: Buffer.from([0x00, 0xa3, 0x26]) })).toBe('00:a3:26')
        expect(displayValue({ type: 'OctetString', value: Buffer.alloc(0) })).toBe('')
        expect(displayValue({ type: 'Counter32', value: 5 })).toBe(5)
    })

    it('orders OIDs numerically', () => {
        expect(compareOids('1.3.6.1.2.1.2.2.1.10.2', '1.3.6.1.2.1.2.2.1.10.10')).toBe(-1)
        expect(compareOids('1.3.6.1.2', '1.3.6.1.2.1')).toBe(-1)
        expect(compareOids('1.3.6.1', '1.3.6.1')).toBe(0)
    })
})

describe('names and paths', () => {
    it('names known tables and scalars', () => {
        expect(snmpSamplePath('1.3.6.1.2.1.2.2.1.10.3')).toBe('/snmp/ifInOctets[ifIndex=3]')
        expect(snmpSamplePath('1.3.6.1.2.1.31.1.1.1.6.12')).toBe('/snmp/ifHCInOctets[ifIndex=12]')
        expect(snmpSamplePath('1.3.6.1.2.1.1.3.0')).toBe('/snmp/sysUpTime')
        expect(snmpSamplePath('1.3.6.1.4.1.2021.10.1.3.2')).toBe('/snmp/laLoad[laIndex=2]')
    })

    it('keeps the numbers for anything else', () => {
        expect(snmpSamplePath('1.3.6.1.4.1.9.2.1.58.0')).toBe('/snmp/1.3.6.1.4.1.9.2.1.58')
        expect(snmpSamplePath('1.3.6.1.4.1.9.9.109.1.1.1.1.8.7')).toBe('/snmp/1.3.6.1.4.1.9.9.109.1.1.1.1.8[index=7]')
        expect(snmpSamplePath('1.3.6.1.2.1.2.2.1.99.3')).toBe('/snmp/1.3.6.1.2.1.2.2.1.99[index=3]')
    })

    it('resolves subtree names and OIDs, with defaults', () => {
        expect(resolveSubtrees('ifXTable\n.1.3.6.1.4.1.2021.11, system')).toEqual(['1.3.6.1.2.1.31.1.1', '1.3.6.1.4.1.2021.11', '1.3.6.1.2.1.1'])
        expect(resolveSubtrees('')).toEqual(['1.3.6.1.2.1.1', '1.3.6.1.2.1.2.2', '1.3.6.1.2.1.31.1.1'])
        expect(() => resolveSubtrees('ifTabel')).toThrow('Unknown SNMP subtree "ifTabel"')
    })
})

/** A UDP agent serving a fixed MIB, with switches for misbehaviour. */
class FakeAgent {
    readonly socket = dgram.createSocket('udp4')
    port = 0
    requests: { pduType: number, oids: string[], maxRepetitions: number }[] = []
    tooBigAbove = Infinity
    silent = false
    backwards = false

    constructor (private readonly mib: VarBind[], private readonly community = 'lab') { }

    async start (): Promise<void> {
        this.socket.on('message', (message, from) => this.answer(message, from))
        await new Promise<void>(resolve => this.socket.bind(0, '127.0.0.1', resolve))
        this.port = this.socket.address().port
    }

    stop (): void { this.socket.close() }

    private answer (message: Buffer, from: dgram.RemoteInfo): void {
        const request = decodeMessage(message)
        const oids = request.varbinds.map(vb => vb.oid)
        this.requests.push({ pduType: request.pduType, oids, maxRepetitions: request.errorIndex })
        if (this.silent || request.community !== this.community) { return }
        const reply = (varbinds: VarBind[], errorStatus = 0): void => {
            this.socket.send(encodeResponse({ community: request.community, requestId: request.requestId, errorStatus, errorIndex: 0, varbinds }), from.port, from.address)
        }
        if (request.pduType === (Tag.GetRequest as number)) {
            reply(oids.map(oid => this.mib.find(vb => vb.oid === oid) ?? { oid, value: { type: 'NoSuchObject', value: null } }))
            return
        }
        const count = request.errorIndex
        if (count > this.tooBigAbove) {
            reply([], 1)
            return
        }
        const after = this.mib.filter(vb => compareOids(vb.oid, oids[0]) > 0)
        const varbinds: VarBind[] = after.slice(0, count)
        while (varbinds.length < count) { varbinds.push({ oid: varbinds[varbinds.length - 1]?.oid ?? oids[0], value: { type: 'EndOfMibView', value: null } }) }
        // From the second page on, answer with the subtree's first OID again.
        if (this.backwards && this.requests.length > 1) { varbinds[0] = { oid: '1.3.6.1.2.1.2.2.1.2.1', value: { type: 'Integer', value: 1 } } }
        reply(varbinds)
    }
}

const counter = (n: number): SnmpValue => ({ type: 'Counter32', value: n })
const MIB: VarBind[] = [
    { oid: '1.3.6.1.2.1.1.3.0', value: { type: 'TimeTicks', value: 12345 } },
    { oid: '1.3.6.1.2.1.1.5.0', value: { type: 'OctetString', value: Buffer.from('fake-agent') } },
    ...[1, 2, 3].map(i => ({ oid: `1.3.6.1.2.1.2.2.1.2.${i}`, value: { type: 'OctetString', value: Buffer.from(`eth${i}`) } as SnmpValue })),
    ...[1, 2, 3].map(i => ({ oid: `1.3.6.1.2.1.2.2.1.10.${i}`, value: counter(i * 1000) })),
    { oid: '1.3.6.1.2.1.31.1.1.1.6.1', value: { type: 'Counter64', value: 2 ** 33 } },
]

describe('walking a fake agent', () => {
    let agent: FakeAgent
    let session: SnmpSession | null = null
    const open = (community = 'lab', timeoutMs = 300, retries = 1): SnmpSession => {
        session = new SnmpSession({ host: '127.0.0.1', port: agent.port, community, timeoutMs, retries })
        return session
    }

    beforeEach(async () => {
        agent = new FakeAgent(MIB)
        await agent.start()
    })
    afterEach(() => {
        session?.close()
        session = null
        agent.stop()
    })

    it('walks a table in GetBulk pages and stops at the end of the subtree', async () => {
        const { varbinds, truncated } = await walkSubtree(open(), '1.3.6.1.2.1.2.2', { maxRepetitions: 4 })
        expect(truncated).toBe(false)
        expect(varbinds.map(vb => snmpSamplePath(vb.oid))).toEqual([
            '/snmp/ifDescr[ifIndex=1]', '/snmp/ifDescr[ifIndex=2]', '/snmp/ifDescr[ifIndex=3]',
            '/snmp/ifInOctets[ifIndex=1]', '/snmp/ifInOctets[ifIndex=2]', '/snmp/ifInOctets[ifIndex=3]',
        ])
        expect(agent.requests.map(r => r.oids[0])).toEqual(['1.3.6.1.2.1.2.2', '1.3.6.1.2.1.2.2.1.10.1'])
    })

    it('stops at the end of the MIB', async () => {
        const { varbinds } = await walkSubtree(open(), '1.3.6.1.2.1.31', { maxRepetitions: 10 })
        expect(varbinds.map(vb => vb.value.value)).toEqual([2 ** 33])
    })

    it('falls back to a Get when the root is an instance', async () => {
        const { varbinds } = await walkSubtree(open(), '1.3.6.1.2.1.1.3.0', { maxRepetitions: 10 })
        expect(varbinds).toEqual([{ ...MIB[0], readAt: expect.any(Number) }])
        expect(agent.requests.map(r => r.pduType)).toEqual([Tag.GetBulkRequest, Tag.GetRequest])
    })

    it('halves max-repetitions when the agent says tooBig', async () => {
        agent.tooBigAbove = 3
        const { varbinds } = await walkSubtree(open(), '1.3.6.1.2.1.2.2', { maxRepetitions: 25 })
        expect(varbinds.length).toBe(6)
        expect(agent.requests.slice(0, 4).map(r => r.maxRepetitions)).toEqual([25, 12, 6, 3])
    })

    it('stops at the cap and says so', async () => {
        const { varbinds, truncated } = await walkSubtree(open(), '1.3.6.1.2.1', { maxRepetitions: 2, maxVarbinds: 3 })
        expect(truncated).toBe(true)
        expect(varbinds.length).toBe(3)
    })

    it('refuses an agent that goes backwards', async () => {
        agent.backwards = true
        await expect(walkSubtree(open(), '1.3.6.1.2.1.2.2', { maxRepetitions: 5 })).rejects.toThrow('went backwards')
    })

    it('times out with a hint when nothing answers (e.g. wrong community)', async () => {
        const started = Date.now()
        await expect(walkSubtree(open('wrong', 150, 1), '1.3.6.1.2.1.1', { maxRepetitions: 5 }))
            .rejects.toThrow(new SnmpTimeoutError(`No answer from 127.0.0.1:${agent.port} after 2 tries of 0.15s (wrong address, port or community?)`))
        expect(Date.now() - started).toBeGreaterThanOrEqual(280)
        expect(agent.requests.length).toBe(2)
    })

    it('polls every subtree into samples, filtered', async () => {
        const samples: CollectorSample[] = []
        const errors: string[] = []
        const poller = startSnmpPoller({
            host: '127.0.0.1', port: agent.port, community: 'lab', timeoutMs: 300, retries: 0,
            subtrees: ['1.3.6.1.2.1.1', '1.3.6.1.2.1.2.2', '1.3.6.1.2.1.31.1.1'], intervalMs: 60_000, maxRepetitions: 10,
            filter: /^(sys|ifInOctets|ifHC)/, targetName: 'fake',
        })
        poller.on('sample', (s: CollectorSample) => samples.push(s))
        poller.on('error', (e: Error) => errors.push(e.message))
        await new Promise(resolve => setTimeout(resolve, 400))
        poller.stop()
        expect(errors).toEqual([])
        expect(samples.map(s => `${s.path}=${String(s.value)}`)).toEqual([
            '/snmp/sysUpTime=12345', '/snmp/sysName=fake-agent',
            '/snmp/ifInOctets[ifIndex=1]=1000', '/snmp/ifInOctets[ifIndex=2]=2000', '/snmp/ifInOctets[ifIndex=3]=3000',
            `/snmp/ifHCInOctets[ifIndex=1]=${2 ** 33}`,
        ])
        expect(samples[0]).toMatchObject({ kind: 'update', target: 'fake', counter: false })
        expect(Math.abs(samples[0].timestampNs / 1e6 - Date.now())).toBeLessThan(2000)
        expect(samples.filter(s => s.counter).map(s => s.path)).toContain('/snmp/ifHCInOctets[ifIndex=1]')
    })

    it('says once per poll that there is no such device, and when a poll went well', async () => {
        const events: string[] = []
        const base = { port: agent.port, community: 'lab', timeoutMs: 300, retries: 0, subtrees: ['1.3.6.1.2.1.1', '1.3.6.1.2.1.2.2', '1.3.6.1.2.1.31'], intervalMs: 60_000, maxRepetitions: 10, filter: null, targetName: 'fake' }
        const pollers = ['no-such-host.invalid', '127.0.0.1'].map(host => {
            const poller = startSnmpPoller({ ...base, host })
            poller.on('error', (e: Error) => events.push(e.message))
            poller.on('good', () => events.push(`good ${host}`))
            return poller
        })
        await new Promise(resolve => setTimeout(resolve, 1000))
        pollers.forEach(p => p.stop())
        expect(events.sort()).toEqual(['There is no address for "no-such-host.invalid"', 'good 127.0.0.1'])
    })

    it('reports a silent agent once per poll and keeps polling', async () => {
        agent.silent = true
        const errors: string[] = []
        const poller = startSnmpPoller({
            host: '127.0.0.1', port: agent.port, community: 'lab', timeoutMs: 100, retries: 0,
            subtrees: ['1.3.6.1.2.1.1', '1.3.6.1.2.1.2.2'], intervalMs: 250, maxRepetitions: 10,
            filter: null, targetName: 'fake',
        })
        poller.on('error', (e: Error) => errors.push(e.message))
        await new Promise(resolve => setTimeout(resolve, 600))
        poller.stop()
        // Two or three polls ran; each gave up after the first subtree.
        expect(errors.length).toBeGreaterThanOrEqual(2)
        expect(new Set(errors).size).toBe(1)
        expect(agent.requests.every(r => r.oids[0] === '1.3.6.1.2.1.1')).toBe(true)
    })
})

// Against a real agent when one is given, e.g.
// SNMP_TEST_AGENT=127.0.0.1:11161 SNMP_TEST_COMMUNITY=public npx jest
const realAgent = process.env.SNMP_TEST_AGENT
const describeReal = realAgent ? describe : describe.skip
describeReal('walking a real agent', () => {
    it('walks system and ifTable like snmpbulkwalk', async () => {
        const [host, port] = (realAgent ?? '').split(':')
        const session = new SnmpSession({ host, port: Number(port || 161), community: process.env.SNMP_TEST_COMMUNITY ?? 'public', timeoutMs: 2000, retries: 1 })
        try {
            const system = await walkSubtree(session, '1.3.6.1.2.1.1', { maxRepetitions: 25 })
            const names = system.varbinds.map(vb => snmpSamplePath(vb.oid))
            expect(names).toEqual(expect.arrayContaining(['/snmp/sysDescr', '/snmp/sysUpTime', '/snmp/sysName']))
            const ifTable = await walkSubtree(session, '1.3.6.1.2.1.2.2', { maxRepetitions: 25 })
            expect(ifTable.varbinds.some(vb => snmpSamplePath(vb.oid).startsWith('/snmp/ifInOctets[ifIndex='))).toBe(true)
            // eslint-disable-next-line no-console
            console.log(`real agent: ${system.varbinds.length} system values, ${ifTable.varbinds.length} ifTable values`)
        } finally {
            session.close()
        }
    })
})
