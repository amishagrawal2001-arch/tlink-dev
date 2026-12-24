// node --experimental-strip-types --test app/lib/navigation.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserAddress, isSamePage, keepOnOwnPage } from './navigation.ts'

const APP = 'file:///Applications/NexTerm.app/Contents/Resources/app.asar/dist/index.html'

/** A window on the app's page: `go` is a click on a link, `open` one that asks for a new window. */
function windowOn (page) {
    const opened = []
    let navigate, newWindow
    keepOnOwnPage({
        getURL: () => page,
        on: (name, listener) => { assert.equal(name, 'will-navigate'); navigate = listener },
        setWindowOpenHandler: handler => { newWindow = handler },
    }, address => opened.push(address))
    return {
        opened,
        go: target => {
            let stayed = false
            navigate({ preventDefault: () => { stayed = true } }, target)
            return stayed ? 'stayed' : 'left'
        },
        open: url => newWindow({ url }).action,
    }
}

test('a link to a website opens in the browser and the window stays on the app', () => {
    const w = windowOn(APP)
    assert.equal(w.go('https://example.com/a?b=c#d'), 'stayed')
    assert.deepEqual(w.opened, ['https://example.com/a?b=c#d'])
})

test('a link that asks for a new window opens in the browser', () => {
    const w = windowOn(APP)
    assert.equal(w.open('https://example.com/buy'), 'deny')
    assert.equal(w.open('mailto:help@example.com'), 'deny')
    assert.deepEqual(w.opened, ['https://example.com/buy', 'mailto:help@example.com'])
})

test('a file, script or other app\'s address goes nowhere', () => {
    const w = windowOn(APP)
    for (const target of ['file:///etc/hosts', 'file://server/share/x.html', 'data:text/html,hi', 'javascript:alert(1)', 'smb://server/share', 'tlink://share/x', 'not an address']) {
        assert.equal(w.go(target), 'stayed', target)
        assert.equal(w.open(target), 'deny', target)
        assert.equal(browserAddress(target), null, target)
    }
    assert.deepEqual(w.opened, [])
})

test('a reload and a place on the same page still work', () => {
    const w = windowOn(APP)
    assert.equal(w.go(APP), 'left')
    assert.equal(w.go(APP + '#section'), 'left')
    assert.deepEqual(w.opened, [])
    assert.equal(isSamePage(APP, APP.replace('index.html', 'other.html')), false)
    assert.equal(isSamePage('', APP), false)
})
