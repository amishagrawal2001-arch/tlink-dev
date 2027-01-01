#!/usr/bin/env node
/**
 * Starts the packaged app and waits until its window is there. The app loads
 * its plugins and compiles its templates when it starts, so a build can pass
 * every other check and still stay on the loading screen.
 *
 * Run: node scripts/check-start.mjs [program [arguments…]]   (default: the app in dist/)
 * Uses a settings folder of its own, and no network.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import * as url from 'node:url'
import { spawn } from 'node:child_process'
import { architecturesOf } from './check-architecture.mjs'

const PATIENCE = 120_000
/** An Intel app on a Mac with an Apple chip: every instruction is translated first. */
const PATIENCE_TRANSLATED = 1_200_000
const root = path.resolve(url.fileURLToPath(new URL('.', import.meta.url)), '..')

/** The program of the app that electron-builder left in dist/. */
export function packagedApp (dist = path.join(root, 'dist'), platform = process.platform) {
    const find = (folder, test) => fs.existsSync(folder) ? fs.readdirSync(folder).filter(test).map(name => path.join(folder, name)) : []
    if (platform === 'darwin') {
        return find(dist, name => name.startsWith('mac')).flatMap(folder => find(folder, name => name.endsWith('.app')))
            .flatMap(app => find(path.join(app, 'Contents/MacOS'), () => true))[0]
    }
    if (platform === 'win32') {
        return find(dist, name => /^win.*unpacked$/.test(name)).flatMap(folder => find(folder, name => name === 'NexTerm.exe'))[0]
    }
    return find(dist, name => /^linux.*unpacked$/.test(name)).flatMap(folder => find(folder, name => ['tlink', 'nexterm', 'NexTerm'].includes(name)))[0]
}

/** The plugins in the package: each of them must load. */
export function packagedPlugins (program) {
    for (const resources of ['resources', '../Resources']) {
        const folder = path.join(path.dirname(program), resources, 'builtin-plugins')
        if (fs.existsSync(folder)) {
            return fs.readdirSync(folder).filter(name => name.startsWith('tlink-')).length
        }
    }
    return 1
}

/** What the window reported that must not be there. */
export function problemsIn (messages) {
    return messages.filter(text => /^(Could not load |Angular bootstrapping error|Bootstrap failed|Trying safe mode|Uncaught )/.test(text)).map(text => text.slice(0, 400))
}

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

function freePort () {
    return new Promise((resolve, reject) => {
        const server = net.createServer().on('error', reject)
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address()
            server.close(() => resolve(port))
        })
    })
}

/** The app's window through Chromium's debugging port: what it reported so far, and expressions evaluated in it. */
async function connect (port) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
    const page = targets.find(target => target.type === 'page' && target.url.includes('index.html'))
    if (!page) {
        throw new Error(`no window yet: ${JSON.stringify(targets.map(target => `${target.type} ${target.url}`)).slice(0, 300)}`)
    }
    const socket = new WebSocket(page.webSocketDebuggerUrl)
    const waiting = new Map()
    const messages = []
    let id = 0
    await new Promise((resolve, reject) => {
        socket.onopen = resolve
        socket.onerror = () => reject(new Error('no connection to the window'))
    })
    socket.onmessage = event => {
        const { id: answered, result, method, params } = JSON.parse(event.data)
        const answer = waiting.get(answered)
        if (typeof answer === 'function') {
            waiting.delete(answered)
            answer(result)
        } else if (method === 'Runtime.consoleAPICalled') {
            messages.push(params.args.map(x => x.value ?? x.description ?? '').join(' '))
        } else if (method === 'Runtime.exceptionThrown') {
            messages.push(`Uncaught ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`)
        }
    }
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const number = ++id
        const timer = setTimeout(() => reject(new Error('the window does not answer')), 10_000)
        waiting.set(number, result => { clearTimeout(timer); resolve(result) })
        socket.send(JSON.stringify({ id: number, method, params }))
    })
    try {
        await send('Runtime.enable') // also sends what was reported before
    } catch (error) {
        socket.close()
        throw error
    }
    return {
        messages,
        close: () => socket.close(),
        evaluate: async expression => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.value,
    }
}

// The loading screen is gone once the app's own page is drawn. While the page is
// still being read it isn't there yet, which a slow machine can show for a moment.
export const STATE = `({
    started: document.readyState !== 'loading' && !!document.querySelector('app-root') && !document.querySelector('.preload-logo'),
    plugins: (window.pluginModules || []).length,
    text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 200),
})`

async function main (program, args) {
    if (!program) {
        console.error('No packaged app in dist/')
        return 1
    }
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'check-start-'))
    fs.mkdirSync(path.join(folder, 'profile'))
    fs.writeFileSync(path.join(folder, 'profile', 'config.yaml'), 'version: 7\nenableAnalytics: false\nenableAutomaticUpdates: false\n')
    const port = await freePort()
    const linux = process.platform === 'linux' ? ['--no-sandbox'] : [] // GitHub's Ubuntu doesn't allow Chromium's
    // Without the build's own variables, which a user doesn't have: russh, for
    // one, reads RUST_TARGET_TRIPLE to find its compiled file.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(RUST_TARGET_TRIPLE|ARCH|CC|CXX|NODE_OPTIONS|TLINK_BUNDLE_OLLAMA|npm_.*)$/i.test(name)))
    const app = spawn(program, [...args, ...linux, `--remote-debugging-port=${port}`, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'], {
        cwd: folder,
        env: { ...env, TLINK_CONFIG_DIRECTORY: path.join(folder, 'profile'), ELECTRON_ENABLE_LOGGING: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    let ended = null
    app.stdout.on('data', data => { output += data })
    app.stderr.on('data', data => { output += data })
    app.on('error', error => { ended = error.message })
    app.on('exit', (code, signal) => { ended ??= `ended with ${signal ?? code}` })

    const expected = packagedPlugins(program)
    const translated = fs.existsSync(program) && !architecturesOf(program).includes(process.arch)
    const patience = translated ? PATIENCE_TRANSLATED : PATIENCE
    const begin = Date.now()
    let state = null
    let messages = []
    while (Date.now() - begin < patience && !state?.started && ended === null && !problemsIn(messages).length) {
        await sleep(1000)
        const page = await connect(port).catch(error => { state = { text: error.cause?.message ?? error.message }; return null })
        if (page) {
            state = await page.evaluate(STATE).catch(error => ({ text: error.message }))
            messages = page.messages
            page.close()
        }
    }
    const seconds = Math.round((Date.now() - begin) / 1000)
    const problems = problemsIn(messages)
    const good = !!state?.started && state.plugins >= expected && !problems.length
    const result = { ...state, expected, translated: translated || undefined, ended: ended ?? undefined }
    app.kill()
    for (let i = 0; i < 20 && ended === null; i++) {
        await sleep(250)
    }
    app.kill('SIGKILL')
    console.log(`${good ? 'The app started' : 'The app did NOT start properly'} after ${seconds} s: ${JSON.stringify(result)}`)
    problems.forEach(line => console.error(line))
    if (!good) {
        console.error(`--- its output:\n${output.length > 8000 ? `${output.slice(0, 4000)}\n…\n${output.slice(-4000)}` : output}`)
    }
    return good ? 0 : 1
}

if (process.argv[1] === url.fileURLToPath(import.meta.url)) {
    process.exit(await main(process.argv[2] ?? packagedApp(), process.argv.slice(3)))
}
