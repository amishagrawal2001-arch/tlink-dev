// What someone who joins a shared session gets: the screen first, then the output that follows.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createRequire } from 'node:module'
import { SessionSharingServer } from './sessionSharingServer.ts'

const { WebSocket } = createRequire(import.meta.url)('ws')
const server = new SessionSharingServer()
const wanted = []
const until = async (what, ms = 5000) => {
    const end = Date.now() + ms
    while (!what()) {
        assert.ok(Date.now() < end, `timed out waiting for ${what}`)
        await new Promise(r => setTimeout(r, 5))
    }
}
let port = 0
console.log = () => undefined

before(async () => {
    port = await server.start(0, '127.0.0.1')
    process.on('session-sharing:screen-wanted', (sessionId, viewerId) => wanted.push([sessionId, viewerId]))
})
after(() => server.stop())
beforeEach(() => {
    wanted.length = 0
    server.registerSession('s1', 'token-1', 'read-only', undefined, undefined, 'switch-1')
})

/** Joins like the viewer's tab does; `text` is all output it got, in order. */
async function join (message = {}) {
    const viewer = { text: '', types: [], ws: new WebSocket(`ws://127.0.0.1:${port}/session`) }
    viewer.ws.on('message', raw => {
        const m = JSON.parse(raw)
        viewer.types.push(m.type)
        viewer.text += m.type === 'output' ? Buffer.from(m.data, 'base64').toString() : ''
    })
    await new Promise((resolve, reject) => { viewer.ws.on('open', resolve); viewer.ws.on('error', reject) })
    viewer.ws.send(JSON.stringify({ type: 'join', sessionId: 's1', token: 'token-1', ...message }))
    await until(() => viewer.types.length)
    return viewer
}
const out = text => server.broadcastOutput('s1', Buffer.from(text))
const screen = (text, id = wanted.at(-1)[1]) => server.sendScreen('s1', id, text === null ? null : Buffer.from(text))

test('the screen comes first, and output that is already on it is not sent again', async () => {
    const viewer = await join()
    assert.deepEqual(wanted.map(w => w[0]), ['s1'])
    out('on the screen already\n')
    screen('SCREEN|')
    out('new')
    await until(() => viewer.text.endsWith('new'))
    assert.equal(viewer.text, 'SCREEN|new')
    assert.deepEqual(viewer.types, ['joined', 'output', 'output'])
})

test('someone already watching gets the output as before, and no second screen', async () => {
    const first = await join()
    screen('A|')
    const second = await join()
    out('x')
    screen('B|')
    out('y')
    await until(() => first.text.endsWith('y') && second.text.endsWith('y'))
    assert.deepEqual([first.text, second.text], ['A|xy', 'B|y'])
})

test('without a screen the viewer gets what was printed since they joined', async () => {
    const viewer = await join()
    out('1')
    out('2')
    screen(null)
    out('3')
    await until(() => viewer.text.endsWith('3'))
    assert.equal(viewer.text, '123')
})

test('no answer within three seconds: the output goes on, and a late screen is ignored', async () => {
    const viewer = await join()
    const id = wanted.at(-1)[1]
    out('1')
    await new Promise(r => setTimeout(r, 1500))
    assert.equal(viewer.text, '')
    await until(() => viewer.text === '1')
    screen('LATE', id)
    out('2')
    await until(() => viewer.text.endsWith('2'))
    assert.equal(viewer.text, '12')
})

test('a lot of output while waiting is passed on instead of piling up', async () => {
    const viewer = await join()
    const chunk = 'x'.repeat(1024 * 1024)
    for (let i = 0; i < 8; i++) { out(chunk) }
    await until(() => viewer.text.length === 8 * chunk.length)
})

test('a wrong token or password asks for no screen', async () => {
    server.registerSession('s1', 'token-1', 'read-only', 'secret')
    for (const wrong of [{ token: 'token-2' }, { password: 'guess' }, {}]) {
        const viewer = await join(wrong)
        out('private')
        await until(() => viewer.ws.readyState === WebSocket.CLOSED)
        assert.deepEqual(viewer.types, ['error'])
    }
    assert.deepEqual(wanted, [])
})

test('a screen for another session or for someone who left goes nowhere', async () => {
    const viewer = await join()
    const id = wanted.at(-1)[1]
    server.sendScreen('s2', id, Buffer.from('other'))
    viewer.ws.close()
    await until(() => server.getViewerCount('s1') === 0)
    screen('gone', id)
    assert.equal(viewer.text, '')
})

test('stopping the server ends every share, also for someone who does not answer', async () => {
    const other = new SessionSharingServer()
    const otherPort = await other.start(0, '127.0.0.1')
    other.registerSession('s1', 'token-1', 'read-only')
    const open = async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${otherPort}/session`)
        await new Promise(r => ws.on('open', r))
        ws.send(JSON.stringify({ type: 'join', sessionId: 's1', token: 'token-1' }))
        await new Promise(r => ws.once('message', r))
        return ws
    }
    const [watching, stuck] = [await open(), await open()]
    stuck._socket.pause()
    let code = 0
    watching.on('close', c => { code = c })
    const started = Date.now()
    await other.stop()
    assert.ok(Date.now() - started < 2500)
    await until(() => code === 1001)
    assert.equal(other.isStarted(), false)
    await other.start(0, '127.0.0.1')
    await other.stop()
})
