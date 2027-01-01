import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STATE } from './check-start.mjs'

/** What the check makes of a page with these elements. */
function look ({ readyState, elements, text = '', pluginModules }) {
    const document = { readyState, querySelector: selector => elements.includes(selector) ? {} : null, body: { innerText: text } }
    return new Function('document', 'window', `return ${STATE}`)(document, { pluginModules })
}

test('a page that is still being read has not started', () => {
    // app-root is there, the loading screen inside it isn't yet
    assert.equal(look({ readyState: 'loading', elements: ['app-root'] }).started, false)
})

test('the loading screen is not the app', () => {
    assert.equal(look({ readyState: 'interactive', elements: ['app-root', '.preload-logo'], text: 'NexTerm' }).started, false)
    assert.equal(look({ readyState: 'complete', elements: ['app-root', '.preload-logo'], text: 'NexTerm' }).started, false)
})

test('the app has started once its own page is drawn', () => {
    assert.deepEqual(look({ readyState: 'complete', elements: ['app-root'], text: 'Start\n  page', pluginModules: [1, 2] }), { started: true, plugins: 2, text: 'Start page' })
})
