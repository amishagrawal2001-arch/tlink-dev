import axios from 'axios'
import { compare as semverCompare } from 'semver'
import { Observable, catchError, from, forkJoin, map, of } from 'rxjs'
import { Injectable, Inject } from '@angular/core'
import { Logger, LogService, PlatformService, BOOTSTRAP_DATA, BootstrapData, PluginInfo } from 'tlink-core'
import { PLUGIN_BLACKLIST } from '../../../app/src/pluginBlacklist'
import { findUpgrades } from '../upgrades'

/** The npm account of Tabby's author. NexTerm runs Tabby's plugins; it has no account of its own. */
const TABBY_NPM_ACCOUNT = 'eugenepankov'

@Injectable({ providedIn: 'root' })
export class PluginManagerService {
    logger: Logger
    userPluginsPath: string
    installedPlugins: PluginInfo[]

    private constructor (
        log: LogService,
        private platform: PlatformService,
        @Inject(BOOTSTRAP_DATA) bootstrapData: BootstrapData,
    ) {
        this.logger = log.create('pluginManager')
        this.installedPlugins = [...bootstrapData.installedPlugins]
        this.installedPlugins.sort((a, b) => a.name.localeCompare(b.name))
        this.userPluginsPath = bootstrapData.userPluginsPath
    }

    /** Every matching package on npm. Fails only when none of the searches got an answer. */
    private listPublished (query?: string): Observable<PluginInfo[]> {
        const search = (prefix: string) => this._listAvailableInternal(`${prefix}-`, `${prefix}-plugin`, query).pipe(
            catchError((err: unknown) => {
                this.logger.warn(`npm search for ${prefix} plugins failed:`, err)
                return of(null)
            }),
        )
        return forkJoin([search('tlink'), search('terminus'), search('tabby')]).pipe(
            map(lists => {
                if (lists.every(x => !x)) {
                    throw new Error('npm could not be reached')
                }
                return lists.flatMap(x => x ?? [])
            }),
        )
    }

    /** Newer versions of the installed plugins, by plugin name. */
    listUpgrades (): Observable<Record<string, PluginInfo|null>> {
        if (this.installedPlugins.every(x => x.isBuiltin)) {
            return of({})
        }
        return this.listPublished('').pipe(map(published => findUpgrades(this.installedPlugins, published)))
    }

    listAvailable (query?: string): Observable<PluginInfo[]> {
        return this.listPublished(query).pipe(
            map(x => {
                const names = new Set<string>()
                return x.filter(item => {
                    if (names.has(item.name)) {
                        return false
                    }
                    names.add(item.name)
                    return true
                })
            }),
            map(x => x.sort((a, b) => a.name.localeCompare(b.name))),
        )
    }

    listInstalled (query: string): Observable<PluginInfo[]> {
        return of(this.installedPlugins.filter(x=>x.name.includes(query)))
    }

    _listAvailableInternal (namePrefix: string, keyword: string, query?: string): Observable<PluginInfo[]> {
        return from(
            axios.get(`https://registry.npmjs.com/-/v1/search?text=keywords%3A${keyword}%20${encodeURIComponent(query ?? '')}&size=250`),
        ).pipe(
            map(response => response.data.objects
                .filter(item => !item.keywords?.includes('tlink-dummy-transition-plugin'))
                .map(item => ({
                    name: item.package.name.substring(namePrefix.length),
                    packageName: item.package.name,
                    description: item.package.description,
                    version: item.package.version,
                    homepage: item.package.links.homepage,
                    author: item.package.author?.name,
                    isOfficial: item.package.publisher.username === TABBY_NPM_ACCOUNT,
                })),
            ),
            map(plugins => plugins.filter(x => x.packageName.startsWith(namePrefix))),
            map(plugins => plugins.filter(x => !PLUGIN_BLACKLIST.includes(x.packageName))),
            map(plugins => {
                const mapping: Record<string, PluginInfo[]> = {}
                for (const p of plugins) {
                    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
                    mapping[p.name] ??= []
                    mapping[p.name].push(p)
                }
                return Object.values(mapping).map(list => {
                    list.sort((a, b) => -semverCompare(a.version, b.version))
                    return list[0]
                })
            }),
            map(plugins => plugins.sort((a, b) => a.name.localeCompare(b.name))),
        )
    }

    async installPlugin (plugin: PluginInfo): Promise<void> {
        try {
            await this.platform.installPlugin(plugin.packageName, plugin.version)
            this.installedPlugins = this.installedPlugins.filter(x => x.packageName !== plugin.packageName)
            this.installedPlugins.push(plugin)
        } catch (err) {
            this.logger.error(err)
            throw err
        }
    }

    async uninstallPlugin (plugin: PluginInfo): Promise<void> {
        try {
            await this.platform.uninstallPlugin(plugin.packageName)
            this.installedPlugins = this.installedPlugins.filter(x => x.packageName !== plugin.packageName)
        } catch (err) {
            this.logger.error(err)
            throw err
        }
    }
}
