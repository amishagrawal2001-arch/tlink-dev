import * as fs from 'fs'
import * as path from 'path'
import { trustedCertificates } from './certificates'

// Same rules as app/src/plugins.ts uses to find plugins at startup.
const PLUGIN_PREFIXES = ['tlink-', 'terminus-', 'tabby-']
const PLUGIN_KEYWORDS = [
    'tlink-plugin', 'tlink-builtin-plugin',
    'tabby-plugin', 'tabby-builtin-plugin',
    'terminus-plugin', 'terminus-builtin-plugin',
]

const MANIFEST_NAME = 'nexterm-user-plugins'

export interface RegistryOptions {
    registry?: string
    ca?: string[]
    strictSSL?: boolean
}

/** Registry, CA file and strict-SSL from the environment, as the old npm 6 installer read them, plus the certificates this computer trusts. */
export function registryOptionsFromEnv (env: Record<string, string | undefined> = process.env, readFile: (file: string) => string = f => fs.readFileSync(f, 'utf8')): RegistryOptions {
    const options: RegistryOptions = {}
    const registry = env.TLINK_NPM_REGISTRY ?? env.NPM_CONFIG_REGISTRY
    if (registry) {
        options.registry = registry
    }
    const cafile = env.TLINK_NPM_CAFILE ?? env.NODE_EXTRA_CA_CERTS
    let extra = ''
    if (cafile) {
        try {
            extra = readFile(cafile)
        } catch (error) {
            console.error(`Plugin manager: cannot read the CA file ${cafile}:`, error)
        }
    }
    options.ca = trustedCertificates(extra)
    const strictSSL = env.TLINK_NPM_STRICT_SSL ?? env.NPM_CONFIG_STRICT_SSL
    if (strictSSL !== undefined) {
        options.strictSSL = ['1', 'true', 'yes'].includes(String(strictSSL).toLowerCase())
    }
    return options
}

function readJson (file: string): any {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
        return null
    }
}

function readDir (dir: string): string[] {
    try {
        return fs.readdirSync(dir)
    } catch {
        return []
    }
}

function isPlugin (info: any): boolean {
    return typeof info?.name === 'string'
        && PLUGIN_PREFIXES.some(prefix => info.name.startsWith(prefix))
        && Array.isArray(info.keywords)
        && info.keywords.some((keyword: string) => PLUGIN_KEYWORDS.includes(keyword))
}

/** The plugins in <dir>/node_modules, by name, with the version installed. Their dependencies are not listed. */
export function findInstalledPlugins (dir: string): Record<string, string> {
    const result: Record<string, string> = {}
    const modules = path.join(dir, 'node_modules')
    for (const entry of readDir(modules)) {
        if (entry.startsWith('.')) {
            continue
        }
        const names = entry.startsWith('@') ? readDir(path.join(modules, entry)).map(x => `${entry}/${x}`) : [entry]
        for (const name of names) {
            const info = readJson(path.join(modules, name, 'package.json'))
            if (info?.name === name && typeof info.version === 'string' && isPlugin(info)) {
                result[name] = info.version
            }
        }
    }
    return result
}

/**
 * Makes <dir>/package.json list every installed plugin.
 *
 * Arborist removes whatever package.json does not ask for. The npm 6 installer never wrote a
 * package.json here, so without this, installing one plugin would delete the others.
 */
export function ensureManifest (dir: string): void {
    const file = path.join(dir, 'package.json')
    const manifest = readJson(file) ?? {
        name: MANIFEST_NAME,
        'private': true,
        description: 'Plugins installed from Settings → Plugins. Managed by the app.',
    }
    manifest.dependencies ??= {}
    let changed = !fs.existsSync(file)
    for (const [name, version] of Object.entries(findInstalledPlugins(dir))) {
        if (!(name in manifest.dependencies)) {
            manifest.dependencies[name] = version
            changed = true
        }
    }
    if (changed) {
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')
    }
}

export class PluginManager {
    private queue: Promise<unknown> = Promise.resolve()
    private registryOptions: () => RegistryOptions

    constructor (registryOptions: () => RegistryOptions = registryOptionsFromEnv) {
        this.registryOptions = registryOptions
    }

    /** Installs <name>@<version> into <dir>/node_modules and keeps every plugin already there. */
    install (dir: string, name: string, version: string): Promise<void> {
        return this.run(dir, { add: [`${name}@${version}`] })
    }

    uninstall (dir: string, name: string): Promise<void> {
        return this.run(dir, { rm: [name] })
    }

    private run (dir: string, change: { add?: string[], rm?: string[] }): Promise<void> {
        // One change at a time: two Arborist runs on the same folder would undo each other.
        const next = this.queue.then(async () => {
            ensureManifest(dir)
            const Arborist = require('@npmcli/arborist')
            const arborist = new Arborist({
                path: dir,
                ...this.registryOptions(),
                // Like npm 6: a plugin's peer dependencies (the app, Angular…) are provided by the app.
                legacyPeerDeps: true,
                // Plugins are bundled JavaScript; nothing in them needs install scripts, and a
                // dependency's script would run unasked.
                ignoreScripts: true,
                // Exact versions, so installing one plugin never upgrades another.
                savePrefix: '',
                audit: false,
                fund: false,
                progress: false,
            })
            await arborist.reify({ ...change, save: true })
        })
        this.queue = next.catch(() => null)
        return next
    }
}


export const pluginManager = new PluginManager()
