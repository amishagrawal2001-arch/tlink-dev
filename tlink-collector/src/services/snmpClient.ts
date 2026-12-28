import * as dgram from 'dgram'
import * as net from 'net'
import { EventEmitter } from 'events'
import { CollectorSample } from '../api/interfaces'
import { ERROR_STATUS_NAMES, SnmpResponse, Tag, VarBind, compareOids, decodeMessage, displayValue, encodeRequest, isUnder } from './snmpBer'
import { snmpSamplePath } from './snmpNames'
import { CollectorHandle, asError } from './source'

/**
 * SNMP v2c over UDP: one socket per source, requests matched to answers
 * by request id, a timeout and retries per request, and a GetBulk walk.
 * Plain Node, so tests can run it against a fake or real agent.
 */

export interface SnmpTarget {
    host: string
    port: number
    community: string
    timeoutMs: number
    retries: number
}

/** No answer after every retry: the usual sign of a wrong community. */
export class SnmpTimeoutError extends Error { }

/** The agent answered, but one subtree can't be read. The others may be fine. */
export class SnmpSubtreeError extends Error { }

interface Pending {
    resolve: (response: SnmpResponse) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
}

export class SnmpSession {
    private readonly socket: dgram.Socket
    private readonly pending = new Map<number, Pending>()
    private nextId = Math.floor(Math.random() * 0x3fffffff) + 1
    private closed = false

    constructor (private readonly target: SnmpTarget) {
        this.socket = dgram.createSocket(net.isIPv6(target.host) ? 'udp6' : 'udp4')
        this.socket.on('message', message => this.onMessage(message))
        this.socket.on('error', error => this.failAll(error))
        // Let the app exit while a socket is open.
        this.socket.unref()
    }

    /** Send a read request, retrying on silence; resolves with the agent's response. */
    async request (pduType: Tag.GetRequest | Tag.GetNextRequest | Tag.GetBulkRequest, oids: string[], maxRepetitions = 0): Promise<SnmpResponse> {
        const { host, port, community, timeoutMs, retries } = this.target
        for (let attempt = 0; attempt <= retries; attempt++) {
            const requestId = this.newRequestId()
            const packet = encodeRequest({ pduType, requestId, community, oids, maxRepetitions })
            try {
                return await this.sendOnce(requestId, packet)
            } catch (error) {
                if (!(error instanceof SnmpTimeoutError)) { throw error }
            }
        }
        const tries = retries + 1
        throw new SnmpTimeoutError(`No answer from ${host}:${port} after ${tries} ${tries === 1 ? 'try' : 'tries'} of ${timeoutMs / 1000}s (wrong address, port or community?)`)
    }

    close (): void {
        if (this.closed) { return }
        this.closed = true
        this.failAll(new Error('SNMP session closed'))
        this.socket.close()
    }

    private newRequestId (): number {
        this.nextId = this.nextId >= 0x7fffffff ? 1 : this.nextId + 1
        return this.nextId
    }

    private sendOnce (requestId: number, packet: Buffer): Promise<SnmpResponse> {
        if (this.closed) { return Promise.reject(new Error('SNMP session closed')) }
        return new Promise<SnmpResponse>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(requestId)
                reject(new SnmpTimeoutError('timeout'))
            }, this.target.timeoutMs)
            this.pending.set(requestId, { resolve, reject, timer })
            this.socket.send(packet, this.target.port, this.target.host, error => {
                if (!error) { return }
                clearTimeout(timer)
                this.pending.delete(requestId)
                reject(error)
            })
        })
    }

    private onMessage (message: Buffer): void {
        // Whatever arrives is untrusted: drop what doesn't decode or
        // doesn't answer a request we're waiting on.
        let response: SnmpResponse | null = null
        try {
            response = decodeMessage(message)
        } catch {
            return
        }
        const waiting = this.pending.get(response.requestId)
        if (!waiting || response.pduType !== (Tag.Response as number)) { return }
        clearTimeout(waiting.timer)
        this.pending.delete(response.requestId)
        waiting.resolve(response)
    }

    private failAll (error: Error): void {
        for (const [id, waiting] of this.pending) {
            clearTimeout(waiting.timer)
            this.pending.delete(id)
            waiting.reject(error)
        }
    }
}

/** Most values one walk collects before stopping (a runaway or huge table). */
export const MAX_WALK_VARBINDS = 20_000

/** A value with the time (ms) it arrived: a large table takes seconds to walk. */
export interface ReadVarBind extends VarBind {
    readAt: number
}

/**
 * Every value under `root`, in OID order, with GetBulk. Halves
 * max-repetitions when the agent says tooBig; stops at the end of the
 * subtree or the MIB, and refuses an agent that doesn't move forward.
 * When nothing is under `root` (it's an instance, like sysUpTime.0), a
 * Get of `root` itself, as snmpwalk does.
 */
export async function walkSubtree (
    session: SnmpSession,
    root: string,
    { maxRepetitions, maxVarbinds = MAX_WALK_VARBINDS }: { maxRepetitions: number, maxVarbinds?: number },
): Promise<{ varbinds: ReadVarBind[], truncated: boolean }> {
    const found: ReadVarBind[] = []
    let current = root
    let repetitions = Math.max(1, maxRepetitions)
    for (;;) {
        const response = await session.request(Tag.GetBulkRequest, [current], repetitions)
        const readAt = Date.now()
        if (response.errorStatus === 1 && repetitions > 1) {
            repetitions = Math.max(1, Math.floor(repetitions / 2))
            continue
        }
        if (response.errorStatus !== 0) {
            throw new SnmpSubtreeError(`The device refused to give ${root}: ${ERROR_STATUS_NAMES[response.errorStatus] ?? `error ${response.errorStatus}`}`)
        }
        let finished = !response.varbinds.length
        for (const varbind of response.varbinds) {
            if (varbind.value.type === 'EndOfMibView' || !isUnder(varbind.oid, root)) {
                finished = true
                break
            }
            if (compareOids(varbind.oid, current) <= 0) {
                throw new SnmpSubtreeError(`The device went backwards while walking ${root} (${varbind.oid} after ${current})`)
            }
            current = varbind.oid
            if (varbind.value.type === 'NoSuchObject' || varbind.value.type === 'NoSuchInstance') { continue }
            found.push({ ...varbind, readAt })
            if (found.length >= maxVarbinds) { return { varbinds: found, truncated: true } }
        }
        if (finished) { break }
    }
    if (!found.length) {
        const response = await session.request(Tag.GetRequest, [root])
        const [only] = response.varbinds as (VarBind | undefined)[]
        if (response.errorStatus === 0 && only && !['NoSuchObject', 'NoSuchInstance', 'EndOfMibView'].includes(only.value.type)) {
            found.push({ ...only, readAt: Date.now() })
        }
    }
    return { varbinds: found, truncated: false }
}

export interface SnmpPollerOptions extends SnmpTarget {
    /** Numeric OIDs to walk each poll. */
    subtrees: string[]
    intervalMs: number
    maxRepetitions: number
    /** Matched against the path after `/snmp/` (e.g. `ifHCInOctets[ifIndex=3]`). */
    filter: RegExp | null
    /** Origin label on every sample (the profile name). */
    targetName: string
}

/**
 * Walk every subtree on an interval and emit each value as a sample.
 * A poll that's still running when the next is due is not doubled up.
 * Errors are reported and the timer keeps going, like the scrape source.
 * When the device can't be reached, the rest of that poll is skipped.
 */
export function startSnmpPoller (options: SnmpPollerOptions): CollectorHandle {
    const events = new EventEmitter() as CollectorHandle
    const session = new SnmpSession(options)
    let running = false
    let stopped = false

    const poll = async (): Promise<void> => {
        if (running || stopped) { return }
        running = true
        const problems: string[] = []
        for (const root of options.subtrees) {
            try {
                const { varbinds, truncated } = await walkSubtree(session, root, { maxRepetitions: options.maxRepetitions })
                for (const varbind of varbinds) {
                    const path = snmpSamplePath(varbind.oid)
                    if (options.filter && !options.filter.test(path.slice('/snmp/'.length))) { continue }
                    const { type } = varbind.value
                    const sample: CollectorSample = {
                        timestampNs: varbind.readAt * 1_000_000,
                        path,
                        value: displayValue(varbind.value),
                        kind: 'update',
                        target: options.targetName,
                        counter: type === 'Counter32' || type === 'Counter64',
                    }
                    events.emit('sample', sample)
                }
                if (truncated) { problems.push(`Stopped walking ${root} after ${MAX_WALK_VARBINDS} values; name a smaller subtree`) }
            } catch (error) {
                problems.push(asError(error).message)
                if (!(error instanceof SnmpSubtreeError)) { break }
            }
            // stop() may have run during the walk (it closes the session).
            // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
            if (stopped) { return }
        }
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (stopped) { return }
        running = false
        if (problems.length) { events.emit('error', new Error(problems.join('\n'))) } else { events.emit('good') }
    }

    const kickoff = setTimeout(() => void poll(), 50)
    const timer = setInterval(() => void poll(), options.intervalMs)
    events.stop = () => {
        stopped = true
        clearTimeout(kickoff)
        clearInterval(timer)
        session.close()
    }
    return events
}
