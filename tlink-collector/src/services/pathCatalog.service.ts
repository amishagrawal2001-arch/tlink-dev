import { Injectable } from '@angular/core'
import { Subscription } from 'rxjs'
import { ProfilesService, TelemetrySourceRef } from 'tlink-core'
import { CollectorProfile } from '../api'
import { CollectorTelemetryBroker } from './telemetryBroker.service'

/**
 * The paths of a collector, for the dashboard editor. There is no fixed list
 * of them: they are whatever the source sends.
 */
@Injectable({ providedIn: 'root' })
export class CollectorPathCatalogService {
    constructor (
        private readonly profiles: ProfilesService,
        private readonly broker: CollectorTelemetryBroker,
    ) { }

    /** The paths starred in the collector's tab. */
    async starredFor (profileId: string): Promise<string[]> {
        const list = await this.profiles.getProfiles({ includeBuiltin: true })
        const found = list.find(p => p.id === profileId && p.type === 'collector') as CollectorProfile | undefined
        return found?.options.starredPaths ? [...found.options.starredPaths] : []
    }

    /**
     * The paths a source sends: at once when it is running already, else after
     * its first whole read. Waits `windowMs` at most (a push source sends when
     * it likes). Says why when there are none because the source has a problem.
     */
    observedFor (profileId: string, windowMs = 15_000): Promise<string[]> {
        const ref: TelemetrySourceRef = { kind: 'collector', profileId }
        return new Promise((resolve, reject) => {
            const seen = new Set<string>()
            let problem: Error | null = null
            const subs = new Subscription()
            let timer: ReturnType<typeof setTimeout> | undefined = undefined
            const finish = (): void => {
                clearTimeout(timer)
                subs.unsubscribe()
                if (!seen.size && problem) { reject(problem) } else { resolve([...seen]) }
            }
            timer = setTimeout(finish, windowMs)
            subs.add(this.broker.observeAll(ref).subscribe(s => seen.add(s.path)))
            subs.add(this.broker.observeProblem(ref).subscribe(p => {
                problem = p
                if (p) { setTimeout(finish) }
            }))
            subs.add(this.broker.observeGood(ref).subscribe(() => { if (seen.size) { setTimeout(finish) } }))
            if (seen.size) { setTimeout(finish) }
        })
    }
}
