import { ConfigProvider as CoreConfigProvider, Platform } from 'tlink-core'

// Fallback base to avoid runtime crashes if the core export is undefined
// eslint-disable-next-line @typescript-eslint/no-unnecessary-condition, @typescript-eslint/no-extraneous-class -- the typings say defined; the fallback is for when the runtime export isn't
const ConfigProvider: any = CoreConfigProvider ?? class {}

/** @hidden */
export class SettingsConfigProvider extends ConfigProvider {
    // The sync token: encrypted for this computer in config.yaml (tlink-core secrets.ts).
    secretPaths = ['configSync.token']

    defaults = {
        configSync: {
            host: null,
            token: null,
            configID: null,
            auto: false,
            parts: {
                hotkeys: true,
                appearance: true,
                vault: true,
            },
        },
        hotkeys: {
            'settings-tab': {
                __nonStructural: true,
            },
        },
    }

    platformDefaults = {
        [Platform.macOS]: {
            hotkeys: {
                settings: ['⌘-,'],
            },
        },
        [Platform.Windows]: {
            hotkeys: {
                settings: ['Ctrl-,'],
            },
        },
        [Platform.Linux]: {
            hotkeys: {
                settings: ['Ctrl-,'],
            },
        },
    }
}
