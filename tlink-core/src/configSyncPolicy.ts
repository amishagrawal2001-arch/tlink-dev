/**
 * Config sync copies config.yaml between computers through a sync server.
 * These settings stay on this computer, in both directions: they're never
 * uploaded, and a download never changes them. Each one can make this
 * computer run something, or quietly weaken its security, without a
 * deliberate action from the user, so taking them from a server would let
 * whoever controls that server (or the synced config) do the same:
 *
 * - `flags`, `electronFlags`: Chromium switches applied at launch.
 * - `terminal.environment`, `terminal.profile`: the environment of every
 *   local shell, and the default shell that opens at launch.
 * - `profileDefaults`, and each profile group's `defaults`: settings every
 *   connection inherits (SSH proxy command, login scripts, forwards, …).
 * - `ssh.verifyHostKeys`, `ssh.knownHosts`: SSH host-key checking.
 * - `chatgpt`: AI Chat, including MCP servers (commands it starts), the
 *   agent's auto-run settings, and each profile's API address and key.
 * - `sessionSharing`: a listener started at launch.
 * - `pluginBlacklist`, `providerBlacklist`: which plugins load.
 * - `configSync`: the sync settings themselves.
 */
export const LOCAL_ONLY_CONFIG_PATHS: readonly string[] = [
    'flags',
    'electronFlags',
    'terminal.environment',
    'terminal.profile',
    'profileDefaults',
    'ssh.verifyHostKeys',
    'ssh.knownHosts',
    'chatgpt',
    'sessionSharing',
    'pluginBlacklist',
    'providerBlacklist',
    'configSync',
]

/** A copy that shares nothing with the source (config values are plain JSON). */
function cloneJson<T> (value: T): T {
    return value === undefined ? value : JSON.parse(JSON.stringify(value))
}

function isTree (value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value)
}

function getPath (root: unknown, keys: string[]): { found: boolean, value?: unknown } {
    let node: unknown = root
    for (const key of keys) {
        if (!isTree(node) || !Object.prototype.hasOwnProperty.call(node, key)) {
            return { found: false }
        }
        node = node[key]
    }
    return { found: true, value: node }
}

function setPath (root: Record<string, unknown>, keys: string[], value: unknown): void {
    let node: Record<string, unknown> = root
    for (const key of keys.slice(0, -1)) {
        if (key === '__proto__') {
            return
        }
        if (!isTree(node[key])) {
            node[key] = {}
        }
        node = node[key] as Record<string, unknown>
    }
    node[keys[keys.length - 1]] = value
}

function deletePath (root: unknown, keys: string[]): void {
    const parent = getPath(root, keys.slice(0, -1))
    if (parent.found && isTree(parent.value)) {
        Reflect.deleteProperty(parent.value, keys[keys.length - 1])
    }
}

function groupsOf (config: unknown): Record<string, unknown>[] {
    const groups = isTree(config) ? config.groups : undefined
    return Array.isArray(groups) ? groups.filter(isTree) : []
}

/** For upload: removes, in place, the local-only settings. Returns `config`. */
export function withoutLocalOnly<T> (config: T, paths: readonly string[] = LOCAL_ONLY_CONFIG_PATHS): T {
    for (const path of paths) {
        deletePath(config, path.split('.'))
    }
    for (const group of groupsOf(config)) {
        Reflect.deleteProperty(group, 'defaults')
    }
    return config
}

/**
 * For download: in place, makes `remote`'s local-only settings this
 * computer's (`local`) — copied where `local` has them, removed where it
 * doesn't. A group's `defaults` come from the local group with the same id;
 * a group that exists only remotely gets none. Returns `remote`.
 */
export function keepLocalOnly<T> (remote: T, local: unknown, paths: readonly string[] = LOCAL_ONLY_CONFIG_PATHS): T {
    if (!isTree(remote)) {
        return remote
    }
    for (const path of paths) {
        const keys = path.split('.')
        const mine = getPath(local, keys)
        if (mine.found) {
            setPath(remote, keys, cloneJson(mine.value))
        } else {
            deletePath(remote, keys)
        }
    }
    const localGroups = new Map(groupsOf(local).map(group => [group.id, group]))
    for (const group of groupsOf(remote)) {
        const mine = localGroups.get(group.id)
        if (mine && Object.prototype.hasOwnProperty.call(mine, 'defaults')) {
            group.defaults = cloneJson(mine.defaults)
        } else {
            Reflect.deleteProperty(group, 'defaults')
        }
    }
    return remote
}
