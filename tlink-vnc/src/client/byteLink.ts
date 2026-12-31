import { connect } from 'net'
import { Observable, Subject } from 'rxjs'

/** A connection to a VNC server, direct or through SSH. */
export interface ByteLink {
    data$: Observable<Uint8Array>
    /** Once, with the reason if there is one. */
    closed$: Observable<string | undefined>
    write: (data: Uint8Array) => void
    close: () => void
}

const CONNECT_TIMEOUT = 15000

const REASONS: Record<string, string> = {
    ECONNREFUSED: 'Nothing answers at {address}. Is screen sharing (VNC) turned on there, and is the port right?',
    ENOTFOUND: 'There is no computer named {host}. Check the address.',
    EHOSTUNREACH: 'There is no way to {host} from here. Check the address and the network.',
    ENETUNREACH: 'There is no way to {host} from here. Check the network.',
    ETIMEDOUT: '{address} doesn\'t answer. Check the address, and that a firewall lets the port through.',
    ECONNRESET: '{address} closed the connection.',
}

export function describeNetworkError (error: Error & { code?: string }, host: string, port: number): string {
    const text = REASONS[error.code ?? '']
    return text ? text.replace('{address}', `${host}:${port}`).replace('{host}', host) : error.message
}

export function connectDirectly (host: string, port: number): Promise<ByteLink> {
    return new Promise((resolve, reject) => {
        const data$ = new Subject<Uint8Array>()
        const closed$ = new Subject<string | undefined>()
        const socket = connect({ host, port })
        socket.setNoDelay(true)
        let connected = false
        let reason: string | undefined = undefined
        const timer = setTimeout(() => {
            socket.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
        }, CONNECT_TIMEOUT)
        socket.on('connect', () => {
            clearTimeout(timer)
            connected = true
            resolve({
                data$,
                closed$,
                write: data => { socket.write(data) },
                close: () => socket.destroy(),
            })
        })
        socket.on('data', data => data$.next(data))
        socket.on('error', error => {
            reason = describeNetworkError(error, host, port)
        })
        socket.on('close', () => {
            clearTimeout(timer)
            if (connected) {
                closed$.next(reason)
                closed$.complete()
            } else {
                reject(new Error(reason ?? describeNetworkError({ code: 'ECONNRESET', name: '', message: '' }, host, port)))
            }
        })
    })
}
