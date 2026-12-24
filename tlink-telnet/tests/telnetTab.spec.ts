// The real telnet tab and session, against a server on this machine.
jest.mock('tlink-terminal', () => ({
    ...jest.requireActual('tlink-terminal'),
    ...require('../../tlink-terminal/tests/stubs/baseTab'),
    ...require('../../tlink-terminal/src/api/connectableTerminalTab.component'),
}))
jest.mock('../../tlink-terminal/src/api/baseTerminalTab.component', () => require('../../tlink-terminal/tests/stubs/baseTab'))
jest.mock('@ng-bootstrap/ng-bootstrap', () => ({}), { virtual: true })

import { AddressInfo, createServer, Server, Socket } from 'net'
import { TelnetTabComponent } from '../src/components/telnetTab.component'

const logger = { info () {}, debug () {}, warn () {}, error () {} }
const injector: any = { get: () => ({ create: () => logger, attach () {}, forget () {} }) }

const until = async (condition: () => any, what = String(condition)) => {
    for (let i = 0; i < 500; i++) {
        if (condition()) {
            return
        }
        await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error(`Never happened: ${what}`)
}

/** Goes on before the network gets a turn. */
async function whileConnecting (tab: any) {
    for (let i = 0; i < 20; i++) {
        await Promise.resolve()
    }
    expect(tab.session.open).toBeFalsy()
    return tab.session
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

let server: Server
let connections: Socket[] = []
let tabs: any[] = []

async function listen (port = 0) {
    server = createServer(socket => {
        connections.push(socket)
        socket.on('error', () => null)
        socket.write('login: ')
    })
    await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve))
    return (server.address() as AddressInfo).port
}

async function stopListening () {
    connections.forEach(c => c.destroy())
    await new Promise(resolve => server.close(resolve))
}

function openTab (port: number, behaviorOnSessionEnd: string) {
    const tab: any = new TelnetTabComponent(injector, null as any)
    tab.profile = { type: 'telnet', name: 'leaf1', behaviorOnSessionEnd, options: { host: '127.0.0.1', port, input: {}, scripts: [] } }
    tab.onFrontendReady()
    tabs.push(tab)
    return tab
}

beforeEach(() => {
    connections = []
    tabs = []
})

afterEach(async () => {
    await Promise.all(tabs.map(t => t.destroy()))
    await stopListening()
})

test('comes back after the server was away', async () => {
    const port = await listen()
    const tab = openTab(port, 'reconnect')
    await until(() => tab.session?.open)
    await stopListening()
    await until(() => tab.text.includes('in 2 s'))
    await listen(port)
    connections = []
    await until(() => connections.length === 1)
    await until(() => tab.session?.open)
    expect(tab.text).toContain('Reconnecting in 1 s')
}, 15000)

test('logging in to a server that hides the password', async () => {
    const port = await listen()
    const tab = openTab(port, 'keep')
    tab.profile.options.inputMode = 'local-echo'
    await until(() => connections.length)
    const [server] = connections
    let typed = ''
    server.on('data', data => {
        // Without our side of the negotiation (IAC + 2 bytes each)
        typed += data.toString('latin1').replace(/\xff[\xfb-\xfe][^]/g, '')
    })
    server.write(Buffer.from([255, 251, 1, 255, 251, 3]))
    server.write('\r\nPassword: ')
    await until(() => tab.text.endsWith('Password: '))
    tab.session.feedFromTerminal(Buffer.from('s3c'))
    tab.session.feedFromTerminal(Buffer.from('\r'))
    await until(() => typed.includes('\r'))
    expect(typed).toBe('s3c\r')
    server.write('\r\nleaf1> ')
    await until(() => tab.text.endsWith('leaf1> '))
    expect(tab.text).not.toContain('s3c')
})

test('a refused first connection offers to reconnect', async () => {
    const port = await listen()
    await stopListening()
    const tab = openTab(port, 'reconnect')
    await until(() => tab.text.includes('Press any key to reconnect\r\n'))
    await listen(port)
    tab.input$.next(Buffer.from('x'))
    await until(() => tab.session?.open)
})

test('Disconnect while connecting ends the try, and a key starts another', async () => {
    const port = await listen()
    const tab = openTab(port, 'reconnect')
    await whileConnecting(tab)
    await tab.disconnect()
    await until(() => tab.text.includes('Press any key to reconnect\r\n'))
    expect(tab.reconnecting).toBe(false)
    tab.input$.next(Buffer.from('x'))
    await until(() => tab.session?.open)
})

test('a tab closed while connecting leaves no connection behind', async () => {
    const port = await listen()
    const tab = openTab(port, 'reconnect')
    const session = await whileConnecting(tab)
    await tab.destroy()
    await pause(200)
    expect(session.open).toBeFalsy()
    expect(connections.filter(c => !c.destroyed)).toHaveLength(0)
})
