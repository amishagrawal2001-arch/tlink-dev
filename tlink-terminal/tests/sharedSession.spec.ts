// Joining a shared session: the viewer's tab gets the name of the shared tab.
import { SharedSessionViewerSession } from '../src/sharedSessionViewer.session'

class FakeSocket {
    static OPEN = 1
    static last: FakeSocket
    readyState = 1
    sent: any[] = []
    onopen?: () => void
    onmessage?: (event: any) => void
    constructor () { FakeSocket.last = this }
    send (text: string) { this.sent.push(JSON.parse(text)) }
    close () { this.readyState = 3 }
}

const link: any = { shareUrl: 'tlink://share/x', wsUrl: 'ws://192.0.2.50:1/session', sessionId: 'abcd1234-1', token: 't', transport: 'ws', tokenIsLegacyPrefix: false }
const injector: any = { get: () => ({ create: () => ({ info () {}, warn () {}, debug () {}, error () {} }) }) }

async function join (message: any) {
    const before = (globalThis as any).WebSocket;
    (globalThis as any).WebSocket = FakeSocket
    try {
        const session = new SharedSessionViewerSession(injector, link)
        const started = session.start({} as any)
        FakeSocket.last.onopen!()
        FakeSocket.last.onmessage!({ data: JSON.stringify({ type: 'joined', sessionId: link.sessionId, ...message }) })
        await started
        return session
    } finally {
        (globalThis as any).WebSocket = before
    }
}

describe('joining a shared session', () => {
    it('takes over the name of the shared tab and the mode', async () => {
        const session = await join({ mode: 'interactive', title: 'switch-1' })
        expect([session.sharedTitle, session.sharingMode]).toEqual(['switch-1', 'interactive'])
    })

    it('has no name when an older NexTerm shares', async () => {
        const session = await join({ mode: 'read-only' })
        expect([session.sharedTitle, session.sharingMode]).toEqual(['', 'read-only'])
    })

    it('keeps the name short and on one line', async () => {
        expect((await join({ title: 'a\u001b[31m\nb' })).sharedTitle).toBe('a[31mb')
        expect((await join({ title: 'x'.repeat(500) })).sharedTitle).toHaveLength(80)
        expect((await join({ title: { no: 'text' } })).sharedTitle).toBe('')
    })
})
