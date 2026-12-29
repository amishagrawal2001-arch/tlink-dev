import { explainProblem, hintFor, plainProblem, problemFromLog } from '../src/services/problems'

// Lines of gnmic 0.46
const line = (err: string) => `time=2026-12-28T16:58:29.992+05:30 level=INFO msg="subscription receive error" target=192.0.2.1:57400 subscription=default-1 err=${JSON.stringify(err)}`

describe('what gnmic logs', () => {
    test('a refused login is final: trying again could lock the account', () => {
        expect(problemFromLog(line('rpc error: code = Unauthenticated desc = JGrpcServer: Session not authenticated/authorized')))
            .toEqual({ message: 'The device refused the login: it wants a valid username and password. Check them in the Auth settings.', final: true, login: true, badPath: false, cancelled: false, lost: false, subscription: 'default-1' })
    })

    test('a lost connection isn\'t: gnmic connects again', () => {
        expect(problemFromLog(line('rpc error: code = Unavailable desc = error reading from server: EOF'))).toEqual({ message: 'The connection was lost. Trying again.', final: false, login: false, badPath: false, cancelled: false, lost: true, subscription: 'default-1' })
        expect(problemFromLog(line('failed to create a subscribe client, target=\'192.0.2.1:57400\', retry in 10s. err=rpc error: code = Unavailable desc = connection error: desc = "transport: Error while dialing: dial tcp 192.0.2.1:57400: connect: connection refused"')))
            .toMatchObject({ message: expect.stringMatching(/^Nothing listens on this port/), final: false, lost: true })
    })

    test('a path the device doesn\'t have is named in its own words', () => {
        expect(problemFromLog('rpc error: code = InvalidArgument desc = Subscription path not supported: /no/such/path'))
            .toEqual({ message: 'Subscription path not supported: /no/such/path (InvalidArgument)', final: true, login: false, badPath: true, cancelled: false, lost: false, subscription: undefined })
    })

    test('too many connections: what to do about it, and gnmic goes on trying', () => {
        expect(problemFromLog(line('rpc error: code = Unavailable desc = JGrpcServer: Max Client connection limit reached')))
            .toMatchObject({ message: expect.stringMatching(/^The device takes no more gNMI connections\. .*max-connections.* Trying again\.$/), final: false, lost: false })
    })

    test('a request made once isn\'t tried again, and doesn\'t say so', () => {
        const get = (err: string) => explainProblem(`target "192.0.2.1:57400" Get request failed: "192.0.2.1:57400" GetRequest failed: rpc error: ${err}\nError: one or more requests failed`)
        expect(get('code = Unavailable desc = JGrpcServer: Max Client connection limit reached')).toMatch(/unless set\)\.$/)
        expect(get('code = Unavailable desc = error reading from server: EOF')).toBe('The connection was lost.')
        expect(get('code = Unimplemented desc = Supported only for configuration')).toMatch(/only with its configuration/)
        expect(get('code = NotFound desc = Requested config not found')).toMatch(/juniper:\/system\/services/)
        expect(get('code = NotFound desc = no such thing')).toBe('no such thing (NotFound)')
    })

    test('a ONCE that the device ended', () => {
        expect(problemFromLog('rpc error: code = Canceled desc = Cancelled on the server side')).toMatchObject({ cancelled: true, message: 'Cancelled on the server side (Canceled)' })
    })

    test('everything else it logs is no problem', () => {
        for (const text of [line('retrying in 5s'), 'Error: one or more requests failed', '', 'time=2026-12-28T16:58:29.990+05:30 level=INFO msg="queuing target" target=192.0.2.1:57400']) {
            expect(problemFromLog(text)).toBeNull()
        }
    })

    test('the device\'s own words, once', () => {
        expect(plainProblem('target "192.0.2.1:57400", capabilities request failed: "192.0.2.1:57400" CapabilitiesRequest failed: rpc error: code = Unavailable desc = try later Error: one or more requests failed')).toBe('try later (Unavailable)')
        expect(hintFor('tls: first record does not look like a TLS handshake')).toMatch(/Insecure/)
        expect(hintFor('something else')).toBe('')
    })
})
