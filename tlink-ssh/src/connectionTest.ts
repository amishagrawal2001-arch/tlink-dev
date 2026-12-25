import type { SSHProfileOptions } from './api/interfaces'

export interface ConnectionTestResult {
    success: boolean
    message: string
    /** What was tried, when the login failed. */
    details?: string
}

/**
 * What a connection test depends on besides the login method. A result shown
 * after one of these changed would be about another connection. Holds no password.
 */
function testedSettings (options: SSHProfileOptions, hasSavedPassword: boolean): string {
    return JSON.stringify([
        options.host, options.port, options.user, options.privateKeys, options.authOrder, hasSavedPassword,
        options.algorithms, options.jumpHost, options.proxyCommand, options.socksProxyHost, options.socksProxyPort, options.httpProxyHost, options.httpProxyPort,
    ])
}

/** The last result of each login method, shown only while it applies. */
export class ConnectionTestResults {
    private results = new Map<string, ConnectionTestResult & { settings: string }>()

    /** Call when the test starts: the form can change before it ends. */
    start (options: SSHProfileOptions, hasSavedPassword: boolean): (result: ConnectionTestResult) => void {
        const method = options.auth ?? 'auto'
        const settings = testedSettings(options, hasSavedPassword)
        this.results.delete(method)
        return result => {
            this.results.set(method, { ...result, settings })
        }
    }

    get (options: SSHProfileOptions, hasSavedPassword: boolean): ConnectionTestResult|null {
        const result = this.results.get(options.auth ?? 'auto')
        return result?.settings === testedSettings(options, hasSavedPassword) ? result : null
    }
}
