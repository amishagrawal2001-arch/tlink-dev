import { ConfigProvider } from 'tlink-core'

/** @hidden */
export class VNCConfigProvider extends ConfigProvider {
    defaults = {
        vnc: {
            /** Fingerprints of servers that have a key of their own and were accepted, by address. */
            knownServers: {
                __nonStructural: true,
            },
            /** Sharing this screen. That it is on is never saved: it doesn't start by itself. */
            server: {
                port: 5900,
                network: false,
                control: false,
                clipboard: false,
                ask: true,
            },
        },
        hotkeys: {
            'restart-vnc-session': [],
        },
    }

    platformDefaults = {}
}
