import { Injectable } from '@angular/core'
import { ConfigProvider } from 'tlink-core'

/**
 * Defaults injected into the app-wide config tree under `collector.*`.
 * Kept minimal — most per-target settings live on the profile itself.
 */
@Injectable()
export class CollectorConfigProvider extends ConfigProvider {
    defaults = {
        collector: {
            enabled: false,
            defaultScrapeIntervalSec: 10,
            maxStreamRows: 1000,
        },
    }

    platformDefaults = {}

    // Encrypted for this computer in config.yaml (tlink-core secrets.ts); the
    // profile password is covered by tlink-core's own declaration.
    secretPaths = [
        'profiles.*.options.bearerToken',
        'profiles.*.options.listenToken',
        'profiles.*.options.snmpCommunity',
    ]
}
