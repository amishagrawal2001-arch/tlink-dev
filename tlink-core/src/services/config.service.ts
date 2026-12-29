import deepClone from 'clone-deep'
import deepEqual from 'deep-equal'
import { v4 as uuidv4 } from 'uuid'
import * as yaml from 'js-yaml'
import { Observable, Subject, AsyncSubject, lastValueFrom } from 'rxjs'
import { Injectable, Inject } from '@angular/core'
import { TranslateService } from '@ngx-translate/core'
import { ConfigProvider } from '../api/configProvider'
import { keepLocalOnly } from '../configSyncPolicy'
import { PlatformService } from '../api/platform'
import { HostAppService } from '../api/hostApp'
import { Vault, VaultService } from './vault.service'
import { serializeFunction } from '../utils'
import { isEncryptedSecret, keychainRefused, mapSecretPaths, mapSecretPathsUnfiltered, openSecret, profileSecretOptionKeys, sealSecret, SecretCipher, stripProfileSecrets, stripSavedTabSecrets } from '../secrets'
import { PartialProfileGroup, ProfileGroup } from '../api/profileProvider'
import { fixDoubleBoundSplitKeys } from '../splitHotkeys'
const deepmerge = require('deepmerge')

// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
export const configMerge = (a, b) => deepmerge(a, b, { arrayMerge: (_d, s) => s }) // eslint-disable-line @typescript-eslint/no-var-requires

// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
export const configMergeByDefault = (a, b) => deepmerge(a, b) // eslint-disable-line @typescript-eslint/no-var-requires

const LATEST_VERSION = 1

function isStructuralMember (v) {
    return v instanceof Object && !(v instanceof Array) &&
        Object.keys(v).length > 0 && !v.__nonStructural
}

function isNonStructuralObjectMember (v): boolean {
    return v instanceof Object && (v instanceof Array || v.__nonStructural)
}

/** @hidden */
export class ConfigProxy {
    constructor (real: Record<string, any>, defaults: Record<string, any>) {
        for (const key in defaults) {
            if (isStructuralMember(defaults[key])) {
                if (!real[key]) {
                    real[key] = {}
                }
                const proxy = new ConfigProxy(real[key], defaults[key])
                Object.defineProperty(
                    this,
                    key,
                    {
                        enumerable: true,
                        configurable: false,
                        get: () => proxy,
                        // Structural members were previously getter-only, which
                        // meant `profile.terminalColorScheme = newScheme` (used
                        // by the color-templates panel) threw "which has only
                        // a getter". Assign onto the SAME underlying object so
                        // the nested proxy's closure over real[key] still sees
                        // the new fields — reassigning real[key] would orphan
                        // the proxy.
                        set: (value: any) => {
                            const target = real[key]
                            for (const existingKey of Object.keys(target)) {
                                Reflect.deleteProperty(target, existingKey)
                            }
                            if (value && typeof value === 'object') {
                                Object.assign(target, value)
                            }
                        },
                    },
                )
            } else {
                Object.defineProperty(
                    this,
                    key,
                    {
                        enumerable: true,
                        configurable: false,
                        get: () => this.__getValue(key),
                        set: (value) => {
                            this.__setValue(key, value)
                        },
                    },
                )
            }
        }

        this.__getValue = (key: string) => { // eslint-disable-line @typescript-eslint/unbound-method
            if (real[key] !== undefined) {
                return real[key]
            } else {
                if (isNonStructuralObjectMember(defaults[key])) {
                    // The object might be modified outside
                    real[key] = this.__getDefault(key)
                    delete real[key].__nonStructural
                    return real[key]
                }
                return this.__getDefault(key)
            }
        }

        this.__getDefault = (key: string) => { // eslint-disable-line @typescript-eslint/unbound-method
            return deepClone(defaults[key])
        }

        this.__setValue = (key: string, value: any) => { // eslint-disable-line @typescript-eslint/unbound-method
            if (deepEqual(value, this.__getDefault(key))) {
                // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
                delete real[key]
            } else {
                real[key] = value
            }
        }

        this.__cleanup = () => { // eslint-disable-line @typescript-eslint/unbound-method
            // Trigger removal of default values
            for (const key in defaults) {
                if (isStructuralMember(defaults[key])) {
                    this[key].__cleanup()
                } else {
                    const v = this.__getValue(key)
                    this.__setValue(key, v)
                }
            }
        }
    }

    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types, @typescript-eslint/no-empty-function
    __getValue (_key: string): any { }
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types, @typescript-eslint/no-empty-function
    __setValue (_key: string, _value: any) { }
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types, @typescript-eslint/no-empty-function
    __getDefault (_key: string): any { }
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types, @typescript-eslint/no-empty-function
    __cleanup () { }
}

@Injectable({ providedIn: 'root' })
export class ConfigService {
    /**
     * Contains the actual config values
     */
    store: any

    /**
     * Whether an app restart is required due to recent changes
     */
    restartRequested: boolean

    /** Fires once when the config is loaded */
    get ready$ (): Observable<boolean> { return this.ready }

    private ready = new AsyncSubject<boolean>()
    private changed = new Subject<void>()
    private _store: any
    private defaults: any
    /** Set by load() when a migration has to be written back right away. */
    private saveAfterLoad = false
    /** From every plugin's `ConfigProvider.secretPaths`. */
    private secretPaths: string[]
    private secretCipher: SecretCipher
    private servicesCache: Record<string, Function[]>|null = null // eslint-disable-line @typescript-eslint/ban-types

    /**
     * The OS keychain refused the app when the config was loaded: the saved
     * passwords and keys are still there, but can't be used until a restart.
     */
    secretsLocked = false

    get changed$ (): Observable<void> { return this.changed }

    /** @hidden */
    // eslint-disable-next-line @typescript-eslint/max-params
    private constructor (
        private hostApp: HostAppService,
        private platform: PlatformService,
        private vault: VaultService,
        private translate: TranslateService,
        @Inject(ConfigProvider) private configProviders: ConfigProvider[],
    ) {
        this.defaults = this.mergeDefaults()
        this.secretPaths = [...new Set(configProviders.flatMap(provider => provider.secretPaths))]
        this.secretCipher = {
            encrypt: plain => this.platform.encryptSecretData(plain),
            decrypt: data => this.platform.decryptSecretData(data),
        }
        setTimeout(() => this.init())
        vault.contentChanged$.subscribe(() => {
            this.store.vault = vault.store
            this.save()
        })
        this.save = serializeFunction(this.save.bind(this))
    }

    mergeDefaults (): unknown {
        const providers = this.configProviders
        return providers.map(provider => {
            let defaults = provider.platformDefaults[this.hostApp.configPlatform] ?? {}
            defaults = configMerge(
                defaults,
                provider.platformDefaults[this.hostApp.platform] ?? {},
            )
            if (provider.defaults) {
                defaults = configMerge(provider.defaults, defaults)
            }
            return defaults
        }).reduce(configMergeByDefault)
    }

    getDefaults (): Record<string, any> {
        const cleanup = o => {
            if (o instanceof Array) {
                return o.map(cleanup)
            } else if (o instanceof Object) {
                const r = {}
                for (const k of Object.keys(o)) {
                    if (k !== '__nonStructural') {
                        r[k] = cleanup(o[k])
                    }
                }
                return r
            } else {
                return o
            }
        }
        return cleanup(this.defaults)
    }

    async load (): Promise<void> {
        const content = await this.platform.loadConfig()
        if (content) {
            this._store = yaml.load(content)
        } else {
            this._store = { version: LATEST_VERSION }
        }
        this._store = await this.maybeDecryptConfig(this._store)
        // API keys and tokens: encrypted in the file, plain in memory.
        let unreadable = 0
        mapSecretPathsUnfiltered(this._store, this.secretPaths, value => {
            const opened = openSecret(this.secretCipher, value)
            unreadable += isEncryptedSecret(opened) ? 1 : 0
            return opened
        })
        this.secretsLocked = keychainRefused(this.secretCipher, unreadable)
        const versionBefore = this._store.version ?? 0
        this.migrate(this._store)
        // A migration that removes data from the file has to reach it: save once.
        this.saveAfterLoad = versionBefore < 13 && this._store.version >= 13
        this.store = new ConfigProxy(this._store, this.defaults)
        this.vault.setStore(this.store.vault)
    }

    async save (): Promise<void> {
        await lastValueFrom(this.ready$)
        if (!this._store) {
            throw new Error('Cannot save an empty store')
        }
        // Scrub undefined values
        let cleanStore = this.sealSecrets(JSON.parse(JSON.stringify(this._store)))
        cleanStore = await this.maybeEncryptConfig(cleanStore)
        await this.platform.saveConfig(yaml.dump(cleanStore))
        this.emitChange()
    }

    /**
     * After config sync downloaded a config encrypted as a whole (readable
     * only once loaded): makes the local-only settings (configSyncPolicy.ts)
     * this computer's again and saves. `local` is this computer's config from
     * before the download, as readRaw() gave it.
     */
    async keepLocalOnlySettings (local: unknown): Promise<void> {
        keepLocalOnly(this._store, local)
        await this.save()
        await this.load()
    }

    /**
     * A copy of the config as stored, secrets in plain text where they could
     * be read here (readRaw() encrypts them). For comparing values: each
     * encryption uses a new IV, so ciphertext never compares equal.
     */
    readPlain (): Record<string, unknown> {
        return JSON.parse(JSON.stringify(this._store))
    }

    /**
     * Reads config YAML as string
     */
    readRaw (): string {
        // Scrub undefined values. Secrets as stored: encrypted for this computer.
        const cleanStore = this.sealSecrets(JSON.parse(JSON.stringify(this._store)))
        return yaml.dump(cleanStore)
    }

    /**
     * Profile option names that hold secrets (`password`, `bearerToken`, …),
     * from the declared `profiles.*.options.<name>` secret paths. Tab
     * recovery leaves these out of saved tab state.
     */
    get secretProfileOptionKeys (): string[] {
        return profileSecretOptionKeys(this.secretPaths)
    }

    /**
     * Encrypts, in place, the secrets (`ConfigProvider.secretPaths`) in a
     * plain copy of the config, as save() writes them, and removes those in
     * saved workspaces and split layouts (an import can bring some). For
     * anything else that writes the config out, such as a backup. Returns the
     * same object.
     */
    sealSecrets<T> (copy: T): T {
        mapSecretPaths(copy, this.secretPaths, value => sealSecret(this.secretCipher, value))
        stripSavedTabSecrets(copy, this.secretProfileOptionKeys)
        return copy
    }

    /**
     * Writes config YAML as string
     */
    async writeRaw (data: string): Promise<void> {
        this._store = yaml.load(data)
        await this.save()
        await this.load()
        this.emitChange()
    }

    requestRestart (): void {
        this.restartRequested = true
    }

    /**
     * Filters a list of Angular services to only include those provided
     * by plugins that are enabled
     *
     * @typeparam T Base provider type
     */
    enabledServices<T extends object> (services: T[]|undefined): T[] { // eslint-disable-line @typescript-eslint/ban-types
        if (!services) {
            return []
        }
        if (!this.servicesCache) {
            this.servicesCache = {}
            for (const imp of window['pluginModules']) {
                const module = imp.ngModule || imp
                if (module.ɵinj?.providers) {
                    this.servicesCache[module.pluginName] = module.ɵinj.providers.map(provider => {
                        return provider.useClass ?? provider.useExisting ?? provider
                    })
                }
            }
        }
        return services.filter(service => {
            for (const pluginName in this.servicesCache) {
                if (this.servicesCache[pluginName].includes(service.constructor)) {
                    const id = `${pluginName}:${service.constructor.name}`
                    return !this.store?.pluginBlacklist?.includes(pluginName)
                        && !this.store?.providerBlacklist?.includes(id)
                }
            }
            return true
        })
    }

    private async init () {
        await this.load()
        this.ready.next(true)
        this.ready.complete()
        if (this.saveAfterLoad) {
            this.saveAfterLoad = false
            void this.save()
        }

        this.hostApp.configChangeBroadcast$.subscribe(async () => {
            await this.load()
            this.emitChange()
        })
    }

    private emitChange (): void {
        this.vault.setStore(this.store.vault)
        this.changed.next()
    }

    // eslint-disable-next-line max-statements
    private migrate (config) {
        config.version ??= 0
        if (config.version < 1) {
            for (const connection of config.ssh?.connections ?? []) {
                if (connection.privateKey) {
                    connection.privateKeys = [connection.privateKey]
                    delete connection.privateKey
                }
            }
            config.version = 1
        }
        if (config.version < 2) {
            config.profiles ??= []
            if (config.terminal?.recoverTabs !== undefined) {
                config.recoverTabs = config.terminal.recoverTabs
                delete config.terminal.recoverTabs
            }
            for (const profile of config.terminal?.profiles ?? []) {
                if (profile.sessionOptions) {
                    profile.options = profile.sessionOptions
                    delete profile.sessionOptions
                }
                profile.type = 'local'
                profile.id = `local:custom:${uuidv4()}`
            }
            if (config.terminal?.profiles) {
                config.profiles = config.terminal.profiles
                delete config.terminal.profiles
                delete config.terminal.environment
                config.terminal.profile = `local:${config.terminal.profile}`
            }
            config.version = 2
        }
        if (config.version < 3) {
            delete config.ssh?.recentConnections
            for (const c of config.ssh?.connections ?? []) {
                const p = {
                    id: `ssh:${uuidv4()}`,
                    type: 'ssh',
                    icon: 'fas fa-desktop',
                    name: c.name,
                    group: c.group ?? undefined,
                    color: c.color,
                    disableDynamicTitle: c.disableDynamicTitle,
                    options: c,
                }
                config.profiles.push(p)
            }
            for (const p of config.profiles ?? []) {
                if (p.type === 'ssh') {
                    if (p.options.jumpHost) {
                        p.options.jumpHost = config.profiles.find(x => x.name === p.options.jumpHost)?.id
                    }
                }
            }
            for (const c of config.serial?.connections ?? []) {
                const p = {
                    id: `serial:${uuidv4()}`,
                    type: 'serial',
                    icon: 'fas fa-microchip',
                    name: c.name,
                    group: c.group ?? undefined,
                    color: c.color,
                    options: c,
                }
                config.profiles.push(p)
            }
            delete config.ssh?.connections
            delete config.serial?.connections
            delete window.localStorage.lastSerialConnection
            config.version = 3
        }
        if (config.version < 4) {
            for (const p of config.profiles ?? []) {
                if (!p.id) {
                    p.id = `${p.type}:custom:${uuidv4()}`
                }
            }
            config.version = 4
        }
        if (config.version < 5) {
            const groups: PartialProfileGroup<ProfileGroup>[] = []
            for (const p of config.profiles ?? []) {
                if (!(p.group ?? '').trim()) {
                    continue
                }

                let group = groups.find(x => x.name === p.group)
                if (!group) {
                    group = {
                        id: uuidv4(),
                        name: `${p.group}`,
                    }
                    groups.push(group)
                }
                p.group = group.id
            }

            const profileGroupCollapsed = JSON.parse(window.localStorage.profileGroupCollapsed ?? '{}')
            for (const g of groups) {
                if (profileGroupCollapsed[g.name]) {
                    const collapsed = profileGroupCollapsed[g.name]
                    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
                    delete profileGroupCollapsed[g.name]
                    profileGroupCollapsed[g.id] = collapsed
                }
            }
            window.localStorage.profileGroupCollapsed = JSON.stringify(profileGroupCollapsed)

            config.groups = groups
            config.version = 5
        }
        if (config.version < 6) {
            if (config.ssh?.clearServiceMessagesOnConnect === false) {
                config.profileDefaults ??= {}
                config.profileDefaults.ssh ??= {}
                config.profileDefaults.ssh.clearServiceMessagesOnConnect = false
                delete config.ssh?.clearServiceMessagesOnConnect
            }
            config.version = 6
        }
        if (config.version < 7) {
            if (!config.configSync?.host || config.configSync?.host === 'https://api.tlink.sh') {
                config.configSync ??= {}
                delete config.configSync.host
                delete config.configSync.token
            }
            config.version = 7
        }
        if (config.version < 8) {
            if (config.profileDefaults?.ssh?.options?.algorithms?.compression) {
                config.profileDefaults.ssh.options.algorithms.compression = ['none']
            }
            for (const p of config.profiles ?? []) {
                if (p.options?.algorithms?.compression) {
                    p.options.algorithms.compression = ['none']
                }
            }
            config.version = 8
        }
        if (config.version < 9) {
            const oldDefaultKex = [
                'mlkem768x25519-sha256',
                'curve25519-sha256',
                'curve25519-sha256@libssh.org',
                'diffie-hellman-group16-sha512',
                'diffie-hellman-group14-sha256',
                'ext-info-c',
                'ext-info-s',
                'kex-strict-c-v00@openssh.com',
                'kex-strict-s-v00@openssh.com',
            ]
            const newDefaultKex = [
                'mlkem768x25519-sha256',
                'curve25519-sha256',
                'curve25519-sha256@libssh.org',
                'ecdh-sha2-nistp256',
                'ecdh-sha2-nistp384',
                'ecdh-sha2-nistp521',
                'diffie-hellman-group-exchange-sha256',
                'diffie-hellman-group16-sha512',
                'diffie-hellman-group14-sha256',
                'ext-info-c',
                'ext-info-s',
                'kex-strict-c-v00@openssh.com',
                'kex-strict-s-v00@openssh.com',
            ]

            const matchesDefaultKex = (list: string[]|undefined): boolean => {
                if (!Array.isArray(list) || list.length !== oldDefaultKex.length) {
                    return false
                }
                const sortedList = [...list].sort()
                const sortedDefault = [...oldDefaultKex].sort()
                return sortedList.every((value, index) => value === sortedDefault[index])
            }

            if (matchesDefaultKex(config.profileDefaults?.ssh?.options?.algorithms?.kex)) {
                config.profileDefaults.ssh.options.algorithms.kex = [...newDefaultKex]
            }

            for (const p of config.profiles ?? []) {
                if (p.type !== 'ssh') {
                    continue
                }
                if (matchesDefaultKex(p.options?.algorithms?.kex)) {
                    p.options.algorithms.kex = [...newDefaultKex]
                }
            }
            config.version = 9
        }
        if (config.version < 10) {
            // Saved workspaces and split layouts held whole tab state,
            // connection passwords included, in plain text. Tab recovery now
            // leaves secrets out (they come back from the stored profile), so
            // drop the copies already saved.
            const keys = this.secretProfileOptionKeys
            for (const workspace of config.workspaces ?? []) {
                stripProfileSecrets(workspace, keys)
            }
            for (const profile of config.profiles ?? []) {
                stripProfileSecrets(profile?.options?.recoveryToken, keys)
            }
            config.version = 10
        }
        if (config.version < 11) {
            // Login scripts became secrets (what they send is often a
            // password): drop the plain copies that saved workspaces and
            // split layouts hold, as for passwords above.
            const keys = this.secretProfileOptionKeys
            for (const workspace of config.workspaces ?? []) {
                stripProfileSecrets(workspace, keys)
            }
            for (const profile of config.profiles ?? []) {
                stripProfileSecrets(profile?.options?.recoveryToken, keys)
            }
            config.version = 11
        }
        if (config.version < 12) {
            // One split key was bound to both Split right and Split down, so
            // nothing split down (splitHotkeys.ts). Saved hotkeys still hold it.
            fixDoubleBoundSplitKeys(config.hotkeys)
            config.version = 12
        }
        if (config.version < 13) {
            // Leaving secrets out didn't work for newly opened tabs until
            // now: drop them from workspaces and split layouts once more.
            stripSavedTabSecrets(config, this.secretProfileOptionKeys)
            config.version = 13
        }
    }

    private async maybeDecryptConfig (store) {
        if (!store.encrypted) {
            return store
        }
        // eslint-disable-next-line @typescript-eslint/init-declarations
        let decryptedVault: Vault
        while (true) {
            try {
                const passphrase = await this.vault.getPassphrase()
                decryptedVault = await this.vault.decrypt(store.vault, passphrase)
                break
            } catch (e) {
                let result = await this.platform.showMessageBox({
                    type: 'error',
                    message: this.translate.instant('Could not decrypt config'),
                    detail: e.toString(),
                    buttons: [
                        this.translate.instant('Try again'),
                        this.translate.instant('Erase config'),
                        this.translate.instant('Quit'),
                    ],
                    defaultId: 0,
                })
                if (result.response === 2) {
                    this.platform.quit()
                }
                if (result.response === 1) {
                    result = await this.platform.showMessageBox({
                        type: 'warning',
                        message: this.translate.instant('Are you sure?'),
                        detail: e.toString(),
                        buttons: [
                            this.translate.instant('Erase config'),
                            this.translate.instant('Quit'),
                        ],
                        defaultId: 1,
                        cancelId: 1,
                    })
                    if (result.response === 1) {
                        this.platform.quit()
                    }
                    return {}
                }
            }
        }
        delete decryptedVault.config.vault
        delete decryptedVault.config.encrypted
        delete decryptedVault.config.configSync
        return {
            ...decryptedVault.config,
            vault: store.vault,
            encrypted: store.encrypted,
            configSync: store.configSync,
        }
    }

    private async maybeEncryptConfig (store) {
        if (!store.encrypted) {
            return store
        }
        const vault = await this.vault.load()
        if (!vault) {
            throw new Error('Vault not configured')
        }
        vault.config = { ...store }
        delete vault.config.vault
        delete vault.config.encrypted
        delete vault.config.configSync
        return {
            vault: await this.vault.encrypt(vault),
            encrypted: true,
            configSync: store.configSync,
        }
    }
}
