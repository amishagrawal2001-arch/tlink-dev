import { Injectable } from '@angular/core'
import { ConfigService } from 'tlink-core'
import { Dashboard } from '../api'

/** The dashboards in the config. */
@Injectable({ providedIn: 'root' })
export class DashboardsStoreService {
    constructor (private readonly config: ConfigService) { }

    private get store (): { dashboards?: Dashboard[] } {
        return this.config.store as { dashboards?: Dashboard[] }
    }

    get all (): Dashboard[] {
        return [...this.store.dashboards ?? []]
    }

    find (id: string): Dashboard | undefined {
        return this.store.dashboards?.find(d => d.id === id)
    }

    /** Replaces the one with this id, or adds it. */
    save (dashboard: Dashboard): void {
        const list = this.all
        const at = list.findIndex(d => d.id === dashboard.id)
        list.splice(at === -1 ? list.length : at, 1, dashboard)
        this.store.dashboards = list
        void this.config.save()
    }

    remove (id: string): void {
        this.store.dashboards = this.all.filter(d => d.id !== id)
        void this.config.save()
    }
}
