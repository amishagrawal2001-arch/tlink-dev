import { Injectable } from '@angular/core'
import { NewTabParameters, PartialProfile, TranslateService, QuickConnectProfileProvider } from 'tlink-core'
import { GnmiProfileSettingsComponent } from './components/gnmiProfileSettings.component'
import { GnmiSessionTabComponent } from './components/gnmiSessionTab.component'
import { GnmiProfile } from './api'
import { GnmiHistoryRetentionService } from './services/historyRetention.service'
import { readyTargets } from './readyProfiles'

/**
 * Registers `gnmi` as a first-class profile type alongside SSH / RDP.
 *
 * The provider's job is threefold:
 *   1. Tell the Profiles UI what to render when the user picks
 *      "New profile → gNMI target" — that's `settingsComponent`.
 *   2. Provide default values for a fresh target — `configDefaults`.
 *      Kept in sync with `GnmiConfigProvider` in ../config.ts.
 *   3. Turn a saved target into a tab on Connect — currently opens
 *      the M2.1 placeholder; M2.2 will swap in the real live view.
 */
@Injectable({ providedIn: 'root' })
export class GnmiProfilesService extends QuickConnectProfileProvider<GnmiProfile> {
    id = 'gnmi'
    name = 'gNMI'
    hasTerminal = false
    supportsQuickConnect = true
    settingsComponent = GnmiProfileSettingsComponent
    configDefaults = {
        icon: 'fas fa-satellite-dish',
        options: {
            host: null,
            port: null,
            username: '',
            password: null,
            security: 'tls',
            encoding: 'JSON_IETF',
            vendor: 'other',
            timeoutMs: 10_000,
            caCertPath: null,
            clientCertPath: null,
            clientKeyPath: null,
            tlsServerName: null,
            useSshLogin: false,
            noLogin: false,
            // An option that isn't listed here can't be read or saved: the
            // form and the tab see the profile through these defaults.
            savedSubscriptions: [],
            starredPaths: [],
            savedHistoryDays: 0,
            writesEnabled: false,
        },
    }

    constructor (
        private translate: TranslateService,
        private history: GnmiHistoryRetentionService,
    ) { super() }

    /** Nobody could find a deleted profile's history again. */
    deleteProfile (profile: GnmiProfile): void {
        this.history.clearAll(profile)
    }

    /**
     * Seed the "New profile" list with a gNMI template so users find
     * this without knowing to type "gnmi" in the QuickConnect field.
     * Same convention every other profile type uses (see tlink-rdp).
     */
    async getBuiltinProfiles (): Promise<PartialProfile<GnmiProfile>[]> {
        return [
            {
                id: 'gnmi:template',
                type: 'gnmi',
                name: this.translate.instant('gNMI target'),
                icon: 'fas fa-satellite-dish',
                options: {
                    host: '',
                    port: 6030,
                    username: '',
                    security: 'tls',
                    encoding: 'JSON_IETF',
                    vendor: 'other',
                },
                isBuiltin: true,
                isTemplate: true,
                weight: -1,
            },
            ...readyTargets(text => this.translate.instant(text)),
        ]
    }

    async getNewTabParameters (profile: GnmiProfile): Promise<NewTabParameters<GnmiSessionTabComponent>> {
        return {
            type: GnmiSessionTabComponent,
            inputs: { profile },
        }
    }

    /**
     * The label shown on the profile card and the tab title. We prefer
     * "user@host:port" when a username is set (matches SSH convention),
     * falling back to "host:port" for anonymous / cert-only setups.
     */
    getSuggestedName (profile: GnmiProfile): string {
        return this.getDescription(profile)
    }

    /**
     * Human-readable description shown alongside the profile name in
     * lists. Same shape as SSH/RDP: user@host:port when we have a
     * user, host:port otherwise.
     */
    getDescription (profile: PartialProfile<GnmiProfile>): string {
        const port = profile.options?.port ? `:${profile.options.port}` : ''
        const host = profile.options?.host
        // An empty host (the built-in template) used to show as just ":6030".
        if (!host) {
            // Among other kinds of connections, "Arista EOS switch" alone doesn't tell that it's telemetry.
            return 'gNMI · no host set'
        }
        return profile.options?.username && !profile.options.noLogin
            ? `${profile.options.username}@${host}${port}`
            : `${host}${port}`
    }

    /**
     * Parse a QuickConnect string into a fresh gNMI profile.
     * Accepted shapes:
     *   host                              → port stays null (must edit)
     *   host:port                         → both set
     *   user@host:port                    → user + host + port
     *   scheme://user@host:port           → scheme prefix stripped
     * Returns null for anything that doesn't look at least host-shaped;
     * the caller then falls through to the next provider.
     */
    quickConnect (query: string): PartialProfile<GnmiProfile> | null {
        let q = query.trim()
        if (!q) { return null }
        // Strip an optional scheme like `gnmi://` so pasted URIs still
        // work — we only support gNMI here so the scheme carries no
        // extra information.
        q = q.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')

        let username = ''
        const at = q.indexOf('@')
        if (at >= 0) {
            username = q.slice(0, at)
            q = q.slice(at + 1)
        }

        let host = q
        let port: number | undefined = undefined
        const colon = q.lastIndexOf(':')
        if (colon > 0) {
            const maybePort = Number(q.slice(colon + 1))
            if (Number.isInteger(maybePort) && maybePort > 0 && maybePort < 65536) {
                host = q.slice(0, colon)
                port = maybePort
            }
        }
        if (!host) { return null }

        // Explicitly set the Arista default (6030) when the user omits
        // the port. Leaving `port` undefined let gnmic fall through to
        // its own built-in default of 57400 (Cisco/Nokia), which
        // doesn't match this profile provider's configDefaults.port of
        // 6030 and surprised users typing bare IPs — they'd get
        // "capabilities request failed: HOST:57400" when they expected
        // 6030. Users with Cisco/Nokia / Junos targets still type the
        // port inline (host:57400 or host:32767), so this only affects
        // the implicit case.
        // Security defaults to insecure (plain gRPC) for QuickConnect —
        // most users typing a bare IP are hitting a lab box with
        // clear-text config (Junos skip-authentication, Arista
        // `management api gnmi transport grpc INSECURE`, etc.) rather
        // than a TLS-fronted production device. Defaulting to TLS made
        // Test Connection fail with "authentication handshake failed:
        // read … connection reset by peer" on first try, forcing users
        // to dive into the Security tab before anything worked. Users
        // on real TLS deployments flip to `tls` / `mtls` in the modal
        // before launching; the per-profile default in configDefaults
        // stays at `tls` so Settings → New Profile remains secure by
        // default.
        return {
            name: username ? `${username}@${host}` : host,
            type: 'gnmi',
            icon: 'fas fa-satellite-dish',
            options: {
                host,
                port: port ?? 6030,
                username,
                security: 'insecure',
                encoding: 'JSON_IETF',
                vendor: 'other',
            },
        }
    }

    /**
     * Serialize a profile back into the compact QuickConnect string
     * so the user can save it back to the tab bar. Inverse of
     * quickConnect(). Returns null when we don't have enough to
     * reconstruct — QuickConnect is best-effort.
     */
    intoQuickConnectString (profile: GnmiProfile): string | null {
        if (!profile.options.host) { return null }
        const port = profile.options.port ? `:${profile.options.port}` : ''
        return profile.options.username && !profile.options.noLogin
            ? `${profile.options.username}@${profile.options.host}${port}`
            : `${profile.options.host}${port}`
    }
}
