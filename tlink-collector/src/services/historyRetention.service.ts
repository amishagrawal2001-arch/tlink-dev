import { Injectable } from '@angular/core'
import { TelemetryHistory } from 'tlink-core'

/** What collectors read, kept on disk for the days their profile asks for. */
@Injectable({ providedIn: 'root' })
export class CollectorHistoryRetentionService extends TelemetryHistory {
    constructor () { super('collector-history') }
}
