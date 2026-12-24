import semverGt from 'semver/functions/gt'

export interface PluginPackage {
    /** Without its prefix: "foo" for tabby-foo and for tlink-foo. */
    name: string
    packageName: string
    version: string
    isBuiltin?: boolean
}

/**
 * The newer version of each installed plugin, by plugin name.
 *
 * Only the plugin's own package counts. tabby-foo and tlink-foo share a name
 * but can have different authors, so one must never be offered as an update
 * of the other. Built-in plugins are updated with NexTerm.
 */
export function findUpgrades <T extends PluginPackage> (installed: PluginPackage[], published: T[]): Record<string, T|null> {
    const upgrades: Record<string, T|null> = {}
    for (const plugin of installed) {
        if (plugin.isBuiltin) {continue}
        upgrades[plugin.name] = published.find(x => x.packageName === plugin.packageName && semverGt(x.version, plugin.version)) ?? null
    }
    return upgrades
}
