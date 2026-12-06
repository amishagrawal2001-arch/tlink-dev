import { Injectable } from '@angular/core'
import { isEncryptedSecret } from 'tlink-core'
import { CollectorProfile } from '../api'
import { CollectorHandle } from './mock.service'
import { compileFilter } from './metricFilter'
import { startInfluxListener } from './influxLineProtocol'

/** Default listen address: this machine only. */
export const INFLUX_DEFAULT_HOST = '127.0.0.1'
/** Default port, the one Telegraf's own influxdb_listener uses. */
export const INFLUX_DEFAULT_PORT = 8186

/** Where a profile's listener listens. */
export function influxListenAddress (profile: Pick<CollectorProfile, 'options'>): { host: string, port: number } {
    const host = (profile.options.listenHost ?? '').trim() || INFLUX_DEFAULT_HOST
    const port = Number(profile.options.listenPort ?? INFLUX_DEFAULT_PORT)
    return { host, port }
}

/**
 * Push source: an InfluxDB write-API listener. Telegraf's
 * `outputs.influxdb` / `outputs.influxdb_v2` (or anything else that
 * writes line protocol to InfluxDB) points at it, and each field it
 * writes arrives as a sample. Same start(profile) → CollectorHandle
 * contract as the scrape sources; stop() closes the port.
 */
@Injectable({ providedIn: 'root' })
export class InfluxCollectorService {
    start (profile: CollectorProfile): CollectorHandle {
        const { host, port } = influxListenAddress(profile)
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error(`InfluxDB listener port must be 1-65535 — got ${profile.options.listenPort}`)
        }
        if (isEncryptedSecret(profile.options.listenToken)) {
            throw new Error('The listener token can\'t be read on this computer (it was saved on another one, or the keychain refused access). Enter it again in the profile.')
        }
        return startInfluxListener({
            host,
            port,
            token: profile.options.listenToken,
            filter: compileFilter(profile.options.metricFilter),
            target: profile.name,
        })
    }
}
