import { Injectable } from '@angular/core'
import { isEncryptedSecret } from 'tlink-core'
import { CollectorProfile } from '../api'
import { CollectorHandle } from './mock.service'
import { compileFilter } from './metricFilter'
import { startSnmpPoller } from './snmpClient'
import { resolveSubtrees } from './snmpNames'

export const SNMP_DEFAULT_PORT = 161
export const SNMP_DEFAULT_COMMUNITY = 'public'
export const SNMP_DEFAULT_MAX_REPETITIONS = 25
export const SNMP_DEFAULT_TIMEOUT_MS = 3000

/** Where a profile's agent is, for descriptions and reports. */
export function snmpAgentAddress (profile: Pick<CollectorProfile, 'options'>): string {
    const host = (profile.options.snmpHost ?? '').trim()
    const port = profile.options.snmpPort ?? SNMP_DEFAULT_PORT
    return `${host.includes(':') ? `[${host}]` : host}:${port}`
}

/**
 * SNMP v2c poll source: walks the profile's subtrees on its interval and
 * emits every value as a sample (`/snmp/ifHCInOctets[ifIndex=3]`, …).
 * Same start(profile) → CollectorHandle contract as the other sources.
 * No v1 (no GetBulk) and no v3 (needs USM auth and privacy).
 */
@Injectable({ providedIn: 'root' })
export class SnmpCollectorService {
    start (profile: CollectorProfile): CollectorHandle {
        const o = profile.options
        const host = (o.snmpHost ?? '').trim()
        if (!host) {
            throw new Error('SNMP source needs the agent\'s address (e.g. 192.0.2.1)')
        }
        const port = Number(o.snmpPort ?? SNMP_DEFAULT_PORT)
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error(`SNMP port must be 1-65535 — got ${o.snmpPort}`)
        }
        if (isEncryptedSecret(o.snmpCommunity)) {
            throw new Error('The SNMP community can\'t be read on this computer (it was saved on another one, or the keychain refused access). Enter it again in the profile.')
        }
        return startSnmpPoller({
            host,
            port,
            community: o.snmpCommunity ?? SNMP_DEFAULT_COMMUNITY,
            timeoutMs: Math.max(200, o.snmpTimeoutMs ?? SNMP_DEFAULT_TIMEOUT_MS),
            retries: 1,
            subtrees: resolveSubtrees(o.snmpSubtrees),
            intervalMs: Math.max(1, o.scrapeIntervalSec ?? 30) * 1000,
            maxRepetitions: Math.min(100, Math.max(1, o.snmpMaxRepetitions ?? SNMP_DEFAULT_MAX_REPETITIONS)),
            filter: compileFilter(o.metricFilter),
            targetName: profile.name,
        })
    }
}
