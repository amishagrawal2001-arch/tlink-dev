import { Injectable } from '@angular/core'
import { NewTabParameters, PartialProfile, TranslateService, QuickConnectProfileProvider, withoutCredentials } from 'tlink-core'
import { CollectorProfileSettingsComponent } from './components/collectorProfileSettings.component'
import { CollectorSessionTabComponent } from './components/collectorSessionTab.component'
import { CollectorProfile } from './api'
import { snmpAgentAddress } from './services/snmp.service'
import { metricsUrl } from './services/prometheus.service'
import { CollectorHistoryRetentionService } from './services/historyRetention.service'

/**
 * Registers 'collector' as a first-class profile type. Separate from
 * gNMI because collectors (Prometheus, Telegraf, InfluxDB) work by
 * scraping / querying pre-collected metrics rather than subscribing
 * to a device — different config surface, different lifecycle, worth
 * different profile.
 */
@Injectable({ providedIn: 'root' })
export class CollectorProfilesService extends QuickConnectProfileProvider<CollectorProfile> {
    id = 'collector'
    name = 'Collector'
    hasTerminal = false
    supportsQuickConnect = true
    settingsComponent = CollectorProfileSettingsComponent
    configDefaults = {
        icon: 'fas fa-database',
        options: {
            source: 'mock',
            scrapeIntervalSec: 10,
            mock: { hostCount: 5, scenario: 'idle' },
            url: null,
            username: '',
            password: null,
            bearerToken: null,
            insecureTls: false,
            metricFilter: null,
            listenHost: '127.0.0.1',
            listenPort: 8186,
            listenToken: null,
            snmpHost: '',
            snmpPort: 161,
            snmpCommunity: 'public',
            snmpSubtrees: '',
            snmpMaxRepetitions: 25,
            snmpTimeoutMs: 3000,
            // What isn't listed here can't be saved, or read from a saved profile.
            savedHistoryDays: 0,
            starredPaths: [],
        },
    }

    constructor (
        private translate: TranslateService,
        private history: CollectorHistoryRetentionService,
    ) { super() }

    /** Nobody could find a deleted profile's history again. */
    deleteProfile (profile: CollectorProfile): void {
        this.history.clearAll(profile)
    }

    async getBuiltinProfiles (): Promise<PartialProfile<CollectorProfile>[]> {
        return [
            {
                id: 'collector:mock-template',
                type: 'collector',
                name: this.translate.instant('Mock metrics source'),
                icon: 'fas fa-flask',
                options: {
                    source: 'mock',
                    scrapeIntervalSec: 5,
                    mock: { hostCount: 5, scenario: 'idle' },
                },
                isBuiltin: true,
                isTemplate: true,
                weight: -1,
            },
            {
                id: 'collector:prometheus-template',
                type: 'collector',
                name: this.translate.instant('Prometheus / Telegraf endpoint'),
                icon: 'fas fa-database',
                options: {
                    source: 'prometheus',
                    scrapeIntervalSec: 15,
                    url: '',
                },
                isBuiltin: true,
                isTemplate: true,
                weight: -1,
            },
            {
                id: 'collector:node-exporter-template',
                type: 'collector',
                name: this.translate.instant('Linux server (node_exporter)'),
                icon: 'fas fa-server',
                options: {
                    source: 'prometheus',
                    scrapeIntervalSec: 15,
                    url: 'http://localhost:9100/metrics',
                },
                isBuiltin: true,
                isTemplate: true,
                weight: -1,
            },
            {
                id: 'collector:influx-template',
                type: 'collector',
                name: this.translate.instant('InfluxDB line protocol (Telegraf push)'),
                icon: 'fas fa-inbox',
                options: {
                    source: 'influx',
                    listenHost: '127.0.0.1',
                    listenPort: 8186,
                },
                isBuiltin: true,
                isTemplate: true,
                weight: -1,
            },
            {
                id: 'collector:snmp-template',
                type: 'collector',
                name: this.translate.instant('SNMP v2c agent'),
                icon: 'fas fa-network-wired',
                options: {
                    source: 'snmp',
                    scrapeIntervalSec: 30,
                    snmpHost: '',
                    snmpPort: 161,
                    snmpCommunity: 'public',
                    snmpSubtrees: 'system\nifTable\nifXTable',
                },
                isBuiltin: true,
                isTemplate: true,
                weight: -1,
            },
        ]
    }

    async getNewTabParameters (profile: CollectorProfile): Promise<NewTabParameters<CollectorSessionTabComponent>> {
        return {
            type: CollectorSessionTabComponent,
            inputs: { profile },
        }
    }

    getSuggestedName (profile: CollectorProfile): string {
        return this.getDescription(profile)
    }

    /**
     * Description shown in profile lists — mock says "mock (Nx idle)";
     * prometheus says "prom → host"; influx says "influx · listen
     * host:port"; snmp says "snmp · host:port". Optimized to be
     * greppable in a long profile list.
     */
    getDescription (profile: PartialProfile<CollectorProfile>): string {
        const src: string = profile.options?.source ?? 'mock'
        if (src === 'mock') {
            const m = profile.options?.mock
            return `mock · ${m?.hostCount ?? 5}× ${m?.scenario ?? 'idle'}`
        }
        if (src === 'prometheus') {
            // An empty URL (the default) used to show as "prom · ".
            const u = profile.options?.url
            if (!u) { return 'prom · no URL set' }
            try { return `prom · ${metricsUrl(u).host}` } catch { return `prom · ${withoutCredentials(u)}` }
        }
        if (src === 'influx') {
            return `influx · listen ${profile.options?.listenHost ?? '127.0.0.1'}:${profile.options?.listenPort ?? 8186}`
        }
        if (src === 'snmp' && profile.options) {
            if (!profile.options.snmpHost) { return 'snmp · no agent set' }
            return `snmp · ${snmpAgentAddress({ options: profile.options as CollectorProfile['options'] })}`
        }
        return src
    }

    /**
     * QuickConnect accepts a URL — infers Prometheus source. Bare
     * "mock" launches a default mock target. Everything else null
     * so the caller falls through.
     */
    quickConnect (query: string): PartialProfile<CollectorProfile> | null {
        const q = query.trim()
        if (!q) { return null }
        if (q.toLowerCase() === 'mock') {
            return {
                name: 'mock target',
                type: 'collector',
                icon: 'fas fa-flask',
                options: { source: 'mock', scrapeIntervalSec: 5, mock: { hostCount: 5, scenario: 'idle' } },
            }
        }
        if (/^https?:\/\//i.test(q)) {
            try {
                const url = new URL(q)
                return {
                    name: url.host,
                    type: 'collector',
                    icon: 'fas fa-database',
                    options: { source: 'prometheus', scrapeIntervalSec: 15, url: q },
                }
            } catch { /* fall through */ }
        }
        return null
    }

    intoQuickConnectString (profile: CollectorProfile): string | null {
        const src: string = profile.options.source
        if (src === 'mock') { return 'mock' }
        if (src === 'prometheus') { return profile.options.url ?? null }
        return null
    }
}
