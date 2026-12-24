interface ComparableProfile {
    id?: string
    type?: string
    options?: Record<string, any>
}

/** The same address reached another way can be another device (two labs with the same addresses behind two jump hosts). */
const ROUTE_OPTIONS = ['jumpHost', 'proxyCommand', 'socksProxyHost', 'socksProxyPort', 'httpProxyHost', 'httpProxyPort']

/** Which device a profile connects to, in a form that can be compared; null when it doesn't say (a local shell). */
function connectionKey (profile: ComparableProfile): string|null {
    const options = profile.options ?? {}
    const text = (value: unknown): string => String(value ?? '').trim()
    const address = text(options.host).toLowerCase()
    // A serial port is an address of its own
    if (!address && !(profile.type === 'serial' && text(options.port))) {
        return null
    }
    return JSON.stringify([
        profile.type,
        address,
        text(options.port),
        text(options.user),
        ...ROUTE_OPTIONS.map(key => text(options[key])),
    ])
}

/**
 * The open tab of a profile: the one opened from it, or else a quick-connect
 * tab (its profile has no id) to the same device. Names and titles are never
 * compared: "leaf1" is also in "leaf10", and two sites can both have a "leaf1".
 *
 * `profile` has to be the full one, with the defaults filled in, like those of the tabs.
 */
export function findTabForProfile <T extends { profile?: ComparableProfile|null }> (tabs: T[], profile: ComparableProfile): T|null {
    if (!profile.id) {
        return null
    }
    const opened = tabs.find(tab => tab.profile?.id === profile.id)
    if (opened) {
        return opened
    }
    const key = connectionKey(profile)
    if (!key) {
        return null
    }
    return tabs.find(tab => tab.profile && !tab.profile.id && connectionKey(tab.profile) === key) ?? null
}
