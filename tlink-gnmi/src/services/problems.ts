/** What a connection problem means and what to do about it; empty when it isn't a known one. */
export function hintFor (message: string): string {
    const m = message.toLowerCase()
    // Junos `grpc clear-text` and Arista `transport grpc` without TLS
    // reset the connection, or answer in clear text, when TLS starts.
    if (m.includes('handshake failed') && m.includes('reset by peer') || m.includes('first record does not look like a tls handshake')) {
        return 'The device doesn\'t use TLS on this port. Choose Insecure in the Security settings.'
    }
    if (m.includes('certificate signed by unknown authority') || m.includes('x509: ') || m.includes('certificate has expired')) {
        return 'The device\'s certificate isn\'t trusted. Add its CA certificate in the Security settings, or choose TLS without the certificate check in a lab.'
    }
    if (m.includes('tls: handshake failure') || m.includes('tls: no cipher suite supported')) {
        return 'The device and NexTerm found no TLS version or cipher that both support.'
    }
    if (m.includes('deadline exceeded') || m.includes('i/o timeout')) {
        return 'No answer in time. Check the address and the port, and that no firewall is in between.'
    }
    if (m.includes('no such host') || m.includes('name resolution')) {
        return 'This host name isn\'t known here. Check it, or enter the IP address.'
    }
    if (m.includes('connection refused')) {
        return 'Nothing listens on this port. Check the port, and that gNMI is turned on on the device.'
    }
    if (m.includes('code = unauthenticated') || m.includes('invalid credentials') || m.includes('authentication failed')) {
        return 'The device refused the login. Check the username and password in the Auth settings.'
    }
    // Junos: `max-connections`, 5 unless it is set.
    if (m.includes('connection limit reached') || m.includes('too many connections')) {
        return 'The device takes no more gNMI connections. Close another collector that uses it, or allow more (Junos: "max-connections" of its grpc service, 5 unless set). Trying again.'
    }
    if (m.includes('code = permissiondenied')) {
        return 'This user isn\'t allowed to do that on the device.'
    }
    // Junos resets like this when it has `skip-authentication` and a login
    // is sent, or when its access list doesn't let this computer in.
    if (m.includes('server preface')) {
        return 'The device accepted the connection, then dropped it. Check that it lets this computer in. A Junos device with skip-authentication wants no username and password.'
    }
    if (m.includes('error reading from server') || m.includes('connection reset') || m.includes('transport is closing')) {
        return 'The connection was lost. Trying again.'
    }
    if (m.includes('code = unavailable') && m.includes('handshake')) {
        return 'The gNMI connection didn\'t come up. If the device doesn\'t use TLS, choose Insecure in the Security settings.'
    }
    return ''
}

/** The device's own words, without gnmic's around them. */
export function plainProblem (message: string): string {
    const text = message.replace(/\s*Error: one or more requests failed\s*$/, '').trim()
    const rpc = /.*rpc error: code = (\w+) desc = ([\s\S]*)$/.exec(text)
    return rpc ? `${rpc[2].trim()} (${rpc[1]})` : text
}

export interface GnmicProblem {
    message: string
    /** Asking again gets the same answer, and a refused login may lock the account. */
    final: boolean
    /** It is the login that was refused, so no path of this device works. */
    login: boolean
    /** The subscription it is about, when gnmic says which. */
    subscription?: string
}

/** What went wrong according to a line of gnmic's log. Null for all that it logs otherwise. */
export function problemFromLog (line: string): GnmicProblem | null {
    let text = line.trim()
    let subscription: string | undefined = undefined
    if (/^time=\S+ level=/.test(text)) {
        subscription = /\bsubscription=(\S+)/.exec(text)?.[1]
        const quoted = /\berr=("(?:[^"\\]|\\.)*"|\S+)/.exec(text)?.[1] ?? ''
        try {
            text = quoted.startsWith('"') ? JSON.parse(quoted) : quoted
        } catch {
            text = quoted
        }
    }
    if (!text || text.startsWith('retrying in ') || text.startsWith('Error: one or more requests failed')) { return null }
    return {
        message: hintFor(text) || plainProblem(text),
        'final': /code = (Unauthenticated|PermissionDenied|InvalidArgument|Unimplemented)\b/.test(text),
        login: /code = Unauthenticated\b/.test(text),
        subscription,
    }
}
