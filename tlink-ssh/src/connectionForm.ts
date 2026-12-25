import type { SSHProfileOptions } from './api/interfaces'

/** The choices under "Connection" in the profile form. */
export type ConnectionMode = 'direct'|'proxyCommand'|'jumpHost'|'socksProxy'|'httpProxy'

export function connectionMode (options: SSHProfileOptions): ConnectionMode {
    if (options.proxyCommand) {
        return 'proxyCommand'
    } else if (options.jumpHost) {
        return 'jumpHost'
    } else if (options.socksProxyHost) {
        return 'socksProxy'
    } else if (options.httpProxyHost) {
        return 'httpProxy'
    }
    return 'direct'
}

function text (value: string|null|undefined): string|undefined {
    return value?.trim() ? value.trim() : undefined
}

/** An emptied number field holds null: the default applies then. */
function number (value: number|null|undefined): number|undefined {
    return value ?? undefined
}

/**
 * The connection settings as the form stores and tests them: only those of
 * the picked mode (the fields of the others keep what was typed), without
 * spaces around names.
 */
export function connectionSettings (options: SSHProfileOptions, mode: ConnectionMode): Partial<SSHProfileOptions> {
    const only = <T>(wanted: ConnectionMode, value: T): T|undefined => mode === wanted ? value : undefined
    return {
        host: text(options.host)!,
        port: number(options.port),
        user: text(options.user) ?? '',
        proxyCommand: only('proxyCommand', text(options.proxyCommand)),
        jumpHost: only('jumpHost', options.jumpHost ?? undefined),
        socksProxyHost: only('socksProxy', text(options.socksProxyHost)),
        socksProxyPort: only('socksProxy', number(options.socksProxyPort)),
        httpProxyHost: only('httpProxy', text(options.httpProxyHost)),
        httpProxyPort: only('httpProxy', number(options.httpProxyPort)),
        keepaliveInterval: number(options.keepaliveInterval),
        keepaliveCountMax: number(options.keepaliveCountMax),
        readyTimeout: number(options.readyTimeout),
    }
}

export function isPort (value: unknown): boolean {
    return Number.isInteger(value) && value as number >= 1 && value as number <= 65535
}

/** Why the settings from `connectionSettings` can't work, or null. */
export function connectionProblem (options: Partial<SSHProfileOptions>, mode: ConnectionMode): string|null {
    if (mode === 'proxyCommand') {
        return options.proxyCommand ? null : 'Enter the proxy command, or set Connection to Direct.'
    }
    if (!options.host) {
        return 'Enter the host.'
    }
    // Without these the connection would go out directly, not through the proxy.
    if (mode === 'jumpHost' && !options.jumpHost) {
        return 'Choose the jump host, or set Connection to Direct.'
    }
    if (mode === 'socksProxy' && !options.socksProxyHost || mode === 'httpProxy' && !options.httpProxyHost) {
        return 'Enter the proxy host, or set Connection to Direct.'
    }
    if ([options.port, options.socksProxyPort, options.httpProxyPort].some(x => x !== undefined && !isPort(x))) {
        return 'A port has to be a number from 1 to 65535.'
    }
    if ([options.keepaliveInterval, options.keepaliveCountMax, options.readyTimeout].some(x => x !== undefined && x < 0)) {
        return 'The keep alive and timeout values can\'t be negative.'
    }
    return null
}

/**
 * The keep alive interval in the whole seconds the SSH library takes. 0 turns
 * it off (the library would send them without a pause).
 */
export function keepaliveSeconds (milliseconds: number|null|undefined): number|undefined {
    const interval = milliseconds ?? 5000
    return interval > 0 ? Math.max(1, Math.round(interval / 1000)) : undefined
}
