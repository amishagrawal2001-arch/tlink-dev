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
import os from 'node:os'
import path from 'node:path'
import * as url from 'node:url'
import { spawn } from 'node:child_process'

const PATIENCE = 120_000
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

/** What the app wrote that must not be there. */
export function problemsIn (output) {
    return output.split(/\r?\n/).filter(line => /Could not load |bootstrapping error|Bootstrap failed|Trying safe mode|Uncaught /.test(line)).map(line => line.trim().slice(0, 400))
}

/** Evaluates an expression in the app's main process. */
function evaluate (address, expression) {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(address)
        const timer = setTimeout(() => { socket.close(); reject(new Error('no answer')) }, 10_000)
        socket.onerror = () => { clearTimeout(timer); reject(new Error('no connection')) }
        socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true } }))
        socket.onmessage = event => {
            const message = JSON.parse(event.data)
            if (message.id === 1) {
                clearTimeout(timer)
                socket.close()
                message.result?.exceptionDetails ? reject(new Error(message.result.exceptionDetails.exception?.description ?? 'failed')) : resolve(message.result?.result?.value)
            }
        }
    })
}

// The loading screen is gone once the app's own page is drawn.
const state = `(async () => {
    const window = require('electron').BrowserWindow.getAllWindows()[0]
    return window && window.webContents.executeJavaScript(\`({
        started: !!document.querySelector('app-root') && !document.querySelector('.preload-logo'),
        plugins: (window.pluginModules || []).length,
        text: document.body.innerText.replace(/\\\\s+/g, ' ').slice(0, 200),
    })\`)
})()`

async function main (program, args) {
    if (!program) {
        console.error('No packaged app in dist/')
        return 1
    }
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'check-start-'))
    fs.mkdirSync(path.join(folder, 'profile'))
    fs.writeFileSync(path.join(folder, 'profile', 'config.yaml'), 'version: 7\nenableAnalytics: false\nenableAutomaticUpdates: false\n')
    const linux = process.platform === 'linux' ? ['--no-sandbox'] : [] // GitHub's Ubuntu doesn't allow Chromium's
    // Without the build's own variables, which a user doesn't have: russh, for
    // one, reads RUST_TARGET_TRIPLE to find its compiled file.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(RUST_TARGET_TRIPLE|ARCH|CC|CXX|NODE_OPTIONS|TLINK_BUNDLE_OLLAMA|npm_.*)$/i.test(name)))
    const app = spawn(program, [...args, ...linux, '--inspect=127.0.0.1:0', '--host-resolver-rules=MAP * ~NOTFOUND'], {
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

    const begin = Date.now()
    let last = null
    while (Date.now() - begin < PATIENCE && !last?.started && ended === null && !problemsIn(output).length) {
        await new Promise(resolve => setTimeout(resolve, 1000))
        const address = /Debugger listening on (ws:\S+)/.exec(output)?.[1]
        last = address ? await evaluate(address, state).catch(error => ({ text: error.message })) : last
    }
    const seconds = Math.round((Date.now() - begin) / 1000)
    const problems = problemsIn(output)
    const good = !!last?.started && last.plugins > 0 && !problems.length
    app.kill()
    for (let i = 0; i < 20 && ended === null; i++) {
        await new Promise(resolve => setTimeout(resolve, 250))
    }
    app.kill('SIGKILL')
    console.log(`${good ? 'The app started' : 'The app did NOT start properly'} after ${seconds} s: ${JSON.stringify({ ...last, ended: last?.started ? undefined : ended })}`)
    problems.forEach(line => console.error(line))
    if (!good) {
        console.error(`--- its output:\n${output.slice(-6000)}`)
    }
    return good ? 0 : 1
}

if (process.argv[1] === url.fileURLToPath(import.meta.url)) {
    process.exit(await main(process.argv[2] ?? packagedApp(), process.argv.slice(3)))
}
