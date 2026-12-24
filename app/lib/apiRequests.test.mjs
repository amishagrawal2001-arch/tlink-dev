// node --experimental-strip-types --test app/lib/apiRequests.test.mjs
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ApiRequests } from './apiRequests.ts'

/** Electron's network code: the test plays the server, through `requests`. */
function start () {
    const hooks = {}, requests = []
    let sessions = 0
    const webRequest = Object.fromEntries(['onBeforeSendHeaders', 'onHeadersReceived', 'onErrorOccurred'].map(name => [name, hook => { hooks[name] = hook }]))
    const net = {
        request: options => {
            const request = Object.assign(new EventEmitter(), {
                options,
                id: requests.length + 1,
                headers: {},
                aborted: false,
                setHeader: (name, value) => { request.headers[name] = value },
                abort: () => { request.aborted = true; request.emit('abort') },
                end: body => {
                    request.body = body
                    hooks.onBeforeSendHeaders({ id: request.id, requestHeaders: { 'User-Agent': 'Mozilla', Accept: '*/*', ...request.headers } }, answer => { request.sent = answer.requestHeaders })
                },
                /** The server's answer starts: the hook sees all its headers. */
                head: responseHeaders => hooks.onHeadersReceived({ id: request.id, responseHeaders }, answer => assert.deepEqual(answer, {})),
                answer: (statusCode, headers = {}) => {
                    const response = Object.assign(new EventEmitter(), { statusCode, statusMessage: 'Said so', headers })
                    request.emit('response', response)
                    return response
                },
            })
            requests.push(request)
            return request
        },
    }
    return { api: new ApiRequests(net, () => { sessions++; return { webRequest } }), requests, sessions: () => sessions }
}
const GET = { url: 'http://lab.test/', method: 'GET', headers: {}, limit: 10 }

test('sends the headers that were typed, in place of the default ones, but none about the connection', async () => {
    const { api, requests } = start()
    const answer = api.send('1:1', { ...GET, method: 'POST', headers: { Cookie: 'a=1', 'user-agent': 'my-tool', Host: 'x.test', 'Content-Length': '9' }, body: new Uint8Array([104, 105]) })
    const [request] = requests
    assert.deepEqual(request.sent, { Accept: '*/*', Cookie: 'a=1', 'user-agent': 'my-tool', Host: 'x.test' })
    // Electron refuses a Host or Referer that is set on the request itself.
    assert.deepEqual(Object.keys(request.headers), ['x-nexterm-request'])
    assert.equal(request.body.toString(), 'hi')
    assert.equal(request.options.credentials, 'omit')
    const response = request.answer(200, { 'Content-Type': 'text/plain', 'X-Two': ['1', '2'] })
    response.emit('data', Buffer.from('he'))
    response.emit('data', Buffer.from('y'))
    response.emit('end')
    const { body, ...rest } = await answer
    assert.equal(Buffer.from(body).toString(), 'hey')
    assert.deepEqual(rest, { status: 200, statusText: 'Said so', headers: { 'content-type': 'text/plain', 'x-two': '1, 2' }, setCookies: [], tooLarge: false })
})

test('gives the cookies of a redirect, each to the request it belongs to', async () => {
    const { api, requests, sessions } = start()
    const answers = [api.send('1:1', GET), api.send('2:1', GET)]
    requests[1].head({ 'set-cookie': ['b=2; Path=/', 'c=3'] })
    requests[0].head({ 'Set-Cookie': ['a=1'] })
    requests[0].emit('redirect', 302, 'GET', 'http://lab.test/next', { location: ['/next'] })
    // Electron does this to a redirect that isn't followed.
    requests[0].emit('error', new Error('Redirect was cancelled'))
    requests[1].answer(200, {}).emit('end')
    const [first, second] = await Promise.all(answers)
    assert.deepEqual([first.status, first.headers.location, first.setCookies, first.error], [302, '/next', ['a=1'], undefined])
    assert.deepEqual([second.status, second.setCookies], [200, ['b=2; Path=/', 'c=3']])
    assert.equal(sessions(), 1)
})

test('stops at the limit, when cancelled, and when the connection fails', async () => {
    const { api, requests } = start()
    const large = api.send('1:1', GET)
    requests[0].answer(200, { a: 'b' }).emit('data', Buffer.alloc(11))
    assert.deepEqual(await large.then(({ status, headers, tooLarge, body, error }) => [status, headers, tooLarge, body.length, error]), [200, { a: 'b' }, true, 0, undefined])
    assert.equal(requests[0].aborted, true)

    const cancelled = api.send('1:2', GET)
    api.cancel('1:1')
    assert.equal(requests[1].aborted, false)
    api.cancel('1:2')
    assert.equal((await cancelled).error, 'Request cancelled')

    const failed = api.send('1:3', GET)
    requests[2].emit('error', new Error('net::ERR_CONNECTION_REFUSED'))
    assert.equal((await failed).error, 'net::ERR_CONNECTION_REFUSED')

    const cut = api.send('1:4', GET)
    requests[3].answer(200).emit('aborted')
    assert.match((await cut).error, /before the whole answer/)
})
