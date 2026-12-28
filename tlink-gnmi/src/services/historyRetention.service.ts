import { Injectable } from '@angular/core'
import { TelemetryHistory } from 'tlink-core'

/** What gNMI targets sent, kept on disk for the days their profile asks for. */
@Injectable({ providedIn: 'root' })
export class GnmiHistoryRetentionService extends TelemetryHistory {
    constructor () { super('gnmi-history') }
}
