import { ConfigProvider } from 'tlink-core'
import { API_CLIENT_SECRET_PATHS } from './secretFields'

export class APIClientConfigProvider extends ConfigProvider {
    defaults = {
        // One entry per id in hotkeys.ts. The ids are dotted, so the
        // Hotkeys settings page looks them up as hotkeys['api-client'][…];
        // without this group the page crashed. Unbound by default: the tab
        // already handles Ctrl/⌘+Enter, S, L and F itself.
        hotkeys: {
            'api-client': {
                send: [],
                save: [],
                'focus-url': [],
                'toggle-history': [],
                find: [],
                cancel: [],
                'import-curl': [],
                help: [],
            },
        },
        apiClient: {
            collections: [],
            environments: [],
            activeEnvironmentId: null,
            history: [],
            cookies: [],
            defaultTimeout: 30000,
        },
    }

    platformDefaults = {}

    // Encrypted in the config file: request credentials, secret variables, cookies.
    secretPaths = API_CLIENT_SECRET_PATHS
}
