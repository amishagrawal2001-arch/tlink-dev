import { ConfigProvider } from 'tlink-core'
import { API_CLIENT_SECRET_PATHS } from './secretFields'

export class APIClientConfigProvider extends ConfigProvider {
    defaults = {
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
