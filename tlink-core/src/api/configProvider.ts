/**
 * Extend to add your own config options
 */
export abstract class ConfigProvider {
    /**
     * Default values, e.g.
     *
     * ```ts
     * defaults = {
     *   myPlugin: {
     *     foo: 1
     *   }
     * }
     * ```
     */
    defaults: any = {}

    /**
     * [[Platform]] specific defaults, e.g.
     *
     * ```ts
     * platformDefaults = {
     *   [Platform.Windows]: {
     *     myPlugin: {
     *       bar: true
     *     }
     *   },
     *   [Platform.macOS]: {
     *     myPlugin: {
     *       bar: false
     *     }
     *   },
     * }
     * ```
     */
    platformDefaults: Record<string, any> = {}

    /**
     * Config paths holding API keys, tokens and the like, stored encrypted
     * for this computer in config.yaml and plain in memory. Dot-separated,
     * with `*` for every array element or object key, e.g.
     *
     * ```ts
     * secretPaths = ['myPlugin.apiKey', 'myPlugin.servers.*.headers.*']
     * ```
     */
    secretPaths: string[] = []
}
