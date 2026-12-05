/**
 * The slice of BER (X.690) that SNMP v2c needs: encoding Get / GetNext /
 * GetBulk requests and decoding responses. No dependencies. Decoding
 * treats its input as untrusted (it comes off the network): every
 * length is bounds-checked and anything malformed throws SnmpDecodeError.
 */

/** BER tags used by SNMP (universal, application and context classes). */
export enum Tag {
    Integer = 0x02,
    OctetString = 0x04,
    Null = 0x05,
    Oid = 0x06,
    Sequence = 0x30,
    IpAddress = 0x40,
    Counter32 = 0x41,
    Gauge32 = 0x42,
    TimeTicks = 0x43,
    Opaque = 0x44,
    Counter64 = 0x46,
    NoSuchObject = 0x80,
    NoSuchInstance = 0x81,
    EndOfMibView = 0x82,
    GetRequest = 0xa0,
    GetNextRequest = 0xa1,
    Response = 0xa2,
    GetBulkRequest = 0xa5,
    Report = 0xa8,
}

/** SNMP v2c's version number on the wire. */
export const SNMP_V2C = 1

export class SnmpDecodeError extends Error { }

/** A decoded value, tagged with its SNMP type. */
export type SnmpValue =
    | { type: 'Integer' | 'Counter32' | 'Gauge32' | 'TimeTicks' | 'Counter64', value: number }
    | { type: 'OctetString', value: Buffer }
    | { type: 'Opaque', value: Buffer }
    | { type: 'Oid' | 'IpAddress', value: string }
    | { type: 'Null' | 'NoSuchObject' | 'NoSuchInstance' | 'EndOfMibView', value: null }

export interface VarBind {
    oid: string
    value: SnmpValue
}

export interface SnmpResponse {
    version: number
    community: string
    pduType: number
    requestId: number
    errorStatus: number
    errorIndex: number
    varbinds: VarBind[]
}

/** RFC 3416 error-status names, for messages. */
export const ERROR_STATUS_NAMES = [
    'noError', 'tooBig', 'noSuchName', 'badValue', 'readOnly', 'genErr', 'noAccess', 'wrongType',
    'wrongLength', 'wrongEncoding', 'wrongValue', 'noCreation', 'inconsistentValue',
    'resourceUnavailable', 'commitFailed', 'undoFailed', 'authorizationError', 'notWritable',
    'inconsistentName',
]

// ─── Encoding ─────────────────────────────────────────────────────

function encodeLength (length: number): Buffer {
    if (length < 0x80) { return Buffer.from([length]) }
    const bytes: number[] = []
    for (let n = length; n > 0; n = Math.floor(n / 256)) { bytes.unshift(n % 256) }
    return Buffer.from([0x80 | bytes.length, ...bytes])
}

function tlv (tag: number, content: Buffer): Buffer {
    return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content])
}

/** A signed INTEGER in the fewest two's-complement bytes. */
export function encodeInteger (value: number, tag: number = Tag.Integer): Buffer {
    if (!Number.isInteger(value) || value < -0x80000000 || value > 0xffffffff) {
        throw new RangeError(`Integer out of range: ${value}`)
    }
    // Peel off low bytes until the rest is pure sign extension of the
    // byte in front (0 with its top bit clear, or -1 with it set).
    const bytes: number[] = []
    let n = BigInt(value)
    for (;;) {
        bytes.unshift(Number(BigInt.asUintN(8, n)))
        n >>= BigInt(8)
        const negative = (bytes[0] & 0x80) !== 0
        if (n === BigInt(negative ? -1 : 0)) { break }
    }
    return tlv(tag, Buffer.from(bytes))
}

/** Parse `1.3.6.1…` (a leading dot is fine) into arcs, or throw. */
export function parseOid (oid: string): number[] {
    const text = oid.trim().replace(/^\./, '')
    if (!/^\d+(\.\d+)+$/.test(text)) { throw new Error(`Not a numeric OID: ${oid}`) }
    const arcs = text.split('.').map(Number)
    if (arcs[0] > 2 || (arcs[0] < 2 && arcs[1] > 39) || arcs.some(a => a > 0xffffffff)) {
        throw new Error(`Not a valid OID: ${oid}`)
    }
    return arcs
}

export function encodeOid (oid: string): Buffer {
    const arcs = parseOid(oid)
    const bytes: number[] = []
    const subIds = [arcs[0] * 40 + arcs[1], ...arcs.slice(2)]
    for (const subId of subIds) {
        const chunk: number[] = [subId % 128]
        for (let n = Math.floor(subId / 128); n > 0; n = Math.floor(n / 128)) { chunk.unshift((n % 128) | 0x80) }
        bytes.push(...chunk)
    }
    return tlv(Tag.Oid, Buffer.from(bytes))
}

/** A request whose varbinds all carry NULL values (every read request). */
export function encodeRequest (
    { pduType, requestId, community, oids, nonRepeaters = 0, maxRepetitions = 0 }:
    { pduType: Tag.GetRequest | Tag.GetNextRequest | Tag.GetBulkRequest, requestId: number, community: string, oids: string[], nonRepeaters?: number, maxRepetitions?: number },
): Buffer {
    const varbinds = tlv(Tag.Sequence, Buffer.concat(oids.map(oid => tlv(Tag.Sequence, Buffer.concat([encodeOid(oid), tlv(Tag.Null, Buffer.alloc(0))])))))
    // GetBulk reuses the error-status / error-index slots for its two counts.
    const second = pduType === Tag.GetBulkRequest ? nonRepeaters : 0
    const third = pduType === Tag.GetBulkRequest ? maxRepetitions : 0
    const pdu = tlv(pduType, Buffer.concat([encodeInteger(requestId), encodeInteger(second), encodeInteger(third), varbinds]))
    return tlv(Tag.Sequence, Buffer.concat([encodeInteger(SNMP_V2C), tlv(Tag.OctetString, Buffer.from(community, 'utf8')), pdu]))
}

/** Encode one value (the agent side; used by tests' fake agent). */
export function encodeValue (value: SnmpValue): Buffer {
    switch (value.type) {
        case 'Integer': return encodeInteger(value.value)
        case 'Counter32': return encodeInteger(value.value, Tag.Counter32)
        case 'Gauge32': return encodeInteger(value.value, Tag.Gauge32)
        case 'TimeTicks': return encodeInteger(value.value, Tag.TimeTicks)
        case 'Counter64': {
            const bytes: number[] = []
            for (let n = BigInt(value.value); n > BigInt(0); n >>= BigInt(8)) { bytes.unshift(Number(BigInt.asUintN(8, n))) }
            if (!bytes.length || bytes[0] & 0x80) { bytes.unshift(0) }
            return tlv(Tag.Counter64, Buffer.from(bytes))
        }
        case 'OctetString': return tlv(Tag.OctetString, value.value)
        case 'Opaque': return tlv(Tag.Opaque, value.value)
        case 'Oid': return encodeOid(value.value)
        case 'IpAddress': return tlv(Tag.IpAddress, Buffer.from(value.value.split('.').map(Number)))
        case 'Null': return tlv(Tag.Null, Buffer.alloc(0))
        case 'NoSuchObject': return tlv(Tag.NoSuchObject, Buffer.alloc(0))
        case 'NoSuchInstance': return tlv(Tag.NoSuchInstance, Buffer.alloc(0))
        case 'EndOfMibView': return tlv(Tag.EndOfMibView, Buffer.alloc(0))
    }
}

/** Encode a whole response message (the agent side; used by tests' fake agent). */
export function encodeResponse (response: Omit<SnmpResponse, 'version' | 'pduType'>): Buffer {
    const varbinds = tlv(Tag.Sequence, Buffer.concat(response.varbinds.map(vb => tlv(Tag.Sequence, Buffer.concat([encodeOid(vb.oid), encodeValue(vb.value)])))))
    const pdu = tlv(Tag.Response, Buffer.concat([encodeInteger(response.requestId), encodeInteger(response.errorStatus), encodeInteger(response.errorIndex), varbinds]))
    return tlv(Tag.Sequence, Buffer.concat([encodeInteger(SNMP_V2C), tlv(Tag.OctetString, Buffer.from(response.community, 'utf8')), pdu]))
}

// ─── Decoding ─────────────────────────────────────────────────────

interface Element {
    tag: number
    content: Buffer
    /** Offset just past this element in the buffer it was read from. */
    end: number
}

function readElement (buf: Buffer, offset: number): Element {
    if (offset + 2 > buf.length) { throw new SnmpDecodeError('truncated element') }
    const tag = buf[offset]
    if ((tag & 0x1f) === 0x1f) { throw new SnmpDecodeError('multi-byte tags are not used by SNMP') }
    let length = buf[offset + 1]
    let start = offset + 2
    if (length & 0x80) {
        const count = length & 0x7f
        if (count === 0 || count > 4) { throw new SnmpDecodeError('unsupported length encoding') }
        if (start + count > buf.length) { throw new SnmpDecodeError('truncated length') }
        length = 0
        for (let i = 0; i < count; i++) { length = length * 256 + buf[start + i] }
        start += count
    }
    const end = start + length
    if (end > buf.length) { throw new SnmpDecodeError('length runs past the end') }
    return { tag, content: buf.subarray(start, end), end }
}

/** Every element inside a constructed element's content; throws when there are fewer than `min`. */
function readChildren (content: Buffer, min = 0, what = 'element'): Element[] {
    const children: Element[] = []
    let offset = 0
    while (offset < content.length) {
        const child = readElement(content, offset)
        children.push(child)
        offset = child.end
    }
    if (children.length < min) { throw new SnmpDecodeError(`${what} is missing fields`) }
    return children
}

function expectTag (element: Element, tag: number, what: string): Element {
    if (element.tag !== tag) { throw new SnmpDecodeError(`expected ${what}`) }
    return element
}

function decodeSigned (content: Buffer): number {
    if (!content.length || content.length > 8) { throw new SnmpDecodeError('bad integer length') }
    let n = BigInt(0)
    for (const byte of content) { n = (n << BigInt(8)) | BigInt(byte) }
    return Number(BigInt.asIntN(content.length * 8, n))
}

function decodeUnsigned (content: Buffer): number {
    // A leading 0x00 keeps the top bit clear, so up to 9 bytes for Counter64.
    if (!content.length || content.length > 9) { throw new SnmpDecodeError('bad unsigned length') }
    let n = BigInt(0)
    for (const byte of content) { n = (n << BigInt(8)) | BigInt(byte) }
    return Number(n)
}

export function decodeOid (content: Buffer): string {
    if (!content.length) { throw new SnmpDecodeError('empty OID') }
    const subIds: number[] = []
    let value = 0
    let pending = false
    for (const byte of content) {
        value = value * 128 + (byte & 0x7f)
        pending = (byte & 0x80) !== 0
        if (!pending) {
            subIds.push(value)
            value = 0
        } else if (value > 0xffffffff) {
            throw new SnmpDecodeError('OID arc too large')
        }
    }
    if (pending) { throw new SnmpDecodeError('truncated OID') }
    const [first, ...rest] = subIds
    const head = first < 80 ? [Math.floor(first / 40), first % 40] : [2, first - 80]
    return [...head, ...rest].join('.')
}

function decodeValue (element: Element): SnmpValue {
    const { tag, content } = element
    switch (tag as Tag) {
        case Tag.Integer: return { type: 'Integer', value: decodeSigned(content) }
        case Tag.OctetString: return { type: 'OctetString', value: Buffer.from(content) }
        case Tag.Opaque: return { type: 'Opaque', value: Buffer.from(content) }
        case Tag.Null: return { type: 'Null', value: null }
        case Tag.Oid: return { type: 'Oid', value: decodeOid(content) }
        case Tag.IpAddress:
            if (content.length !== 4) { throw new SnmpDecodeError('bad IpAddress') }
            return { type: 'IpAddress', value: [...content].join('.') }
        case Tag.Counter32: return { type: 'Counter32', value: decodeUnsigned(content) }
        case Tag.Gauge32: return { type: 'Gauge32', value: decodeUnsigned(content) }
        case Tag.TimeTicks: return { type: 'TimeTicks', value: decodeUnsigned(content) }
        case Tag.Counter64: return { type: 'Counter64', value: decodeUnsigned(content) }
        case Tag.NoSuchObject: return { type: 'NoSuchObject', value: null }
        case Tag.NoSuchInstance: return { type: 'NoSuchInstance', value: null }
        case Tag.EndOfMibView: return { type: 'EndOfMibView', value: null }
        default: throw new SnmpDecodeError(`unknown value type 0x${tag.toString(16)}`)
    }
}

/** A whole SNMP v1/v2c message (any PDU type). */
export function decodeMessage (buf: Buffer): SnmpResponse {
    const message = expectTag(readElement(buf, 0), Tag.Sequence, 'message sequence')
    const [version, community, pdu] = readChildren(message.content, 3, 'message')
    const [requestId, errorStatus, errorIndex, varbindList] = readChildren(pdu.content, 4, 'PDU')
    const varbinds = readChildren(expectTag(varbindList, Tag.Sequence, 'varbind list').content).map(vb => {
        const [name, value] = readChildren(expectTag(vb, Tag.Sequence, 'varbind').content, 2, 'varbind')
        return { oid: decodeOid(expectTag(name, Tag.Oid, 'varbind OID').content), value: decodeValue(value) }
    })
    return {
        version: decodeSigned(expectTag(version, Tag.Integer, 'version').content),
        community: expectTag(community, Tag.OctetString, 'community').content.toString('utf8'),
        pduType: pdu.tag,
        requestId: decodeSigned(expectTag(requestId, Tag.Integer, 'request id').content),
        errorStatus: decodeSigned(expectTag(errorStatus, Tag.Integer, 'error status').content),
        errorIndex: decodeSigned(expectTag(errorIndex, Tag.Integer, 'error index').content),
        varbinds,
    }
}

// ─── Values and OIDs ──────────────────────────────────────────────

/** -1, 0 or 1: numeric OID order (the order SNMP walks in). */
export function compareOids (a: string, b: string): number {
    const x = a.split('.').map(Number)
    const y = b.split('.').map(Number)
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
        if (x[i] !== y[i]) { return x[i] < y[i] ? -1 : 1 }
    }
    return Math.sign(x.length - y.length)
}

/** True when `oid` is strictly inside the subtree rooted at `root`. */
export function isUnder (oid: string, root: string): boolean {
    return oid.startsWith(`${root}.`)
}

/**
 * A value as the collector shows it: numbers stay numbers; an OCTET
 * STRING is text when it's printable, otherwise colon-separated hex
 * (MAC addresses, binary blobs); OIDs and IP addresses are strings.
 */
export function displayValue (value: SnmpValue): number | string | null {
    if (value.type === 'OctetString' || value.type === 'Opaque') {
        const bytes = value.value
        const printable = bytes.length > 0 && bytes.every(b => (b >= 0x20 && b < 0x7f) || b === 0x09 || b === 0x0a || b === 0x0d)
        return printable || !bytes.length ? bytes.toString('utf8') : [...bytes].map(b => b.toString(16).padStart(2, '0')).join(':')
    }
    return value.value
}
