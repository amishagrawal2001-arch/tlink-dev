// node --experimental-strip-types --test app/lib/logFile.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { register } from 'node:module'

// logFile.ts imports electron, which only the app has: a stand-in is enough here.
register(`data:text/javascript,${encodeURIComponent(`export async function resolve (specifier, context, next) {
    if (specifier === 'electron') {
        return { url: 'data:text/javascript,' + encodeURIComponent('export const app = { getPath: () => "/nonexistent" }; export const ipcMain = { on () {} }'), shortCircuit: true }
    }
    return next(specifier, context)
}`)}`)
const { LogFile } = await import('./logFile.ts')

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-test-'))

test('writes lines with time, level and source; continues multi-line text indented', async () => {
    const file = path.join(tempDir(), 'logs', 'app.log')
    const log = new LogFile(() => file)
    log.write('warn', 'SFTP', 'Download of /a stopped')
    log.write('error', 'main', 'Error: boom\n    at x')
    await log.flushed()
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z WARN  \[SFTP\] Download of \/a stopped$/)
    assert.match(lines[1], /ERROR \[main\] Error: boom$/)
    assert.equal(lines[2], '        at x')
})

test('rotates at 5 MB and keeps three older files', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'app.log')
    const log = new LogFile(() => file)
    const line = 'x'.repeat(19_000)
    // About 20 MB in all: the current file plus .1 … .3, nothing older
    for (let i = 0; i < 1100; i++) {
        log.write('info', 'test', line)
        if (i % 50 === 0) {
            await log.flushed()
        }
    }
    await log.flushed()
    const names = fs.readdirSync(dir).sort()
    assert.deepEqual(names, ['app.log', 'app.log.1', 'app.log.2', 'app.log.3'])
    for (const name of names) {
        assert.ok(fs.statSync(path.join(dir, name)).size <= 5 * 1024 * 1024, name)
    }
})

test('cuts very long messages', async () => {
    const file = path.join(tempDir(), 'app.log')
    const log = new LogFile(() => file)
    log.write('info', 'test', 'y'.repeat(50_000))
    await log.flushed()
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(text.length < 21_000)
    assert.match(text, /… \(30000 more characters\)\n$/)
})

test('a file it cannot write is skipped without an error', async () => {
    const dir = tempDir()
    // A folder where the file should be: appendFile fails
    fs.mkdirSync(path.join(dir, 'app.log'))
    const log = new LogFile(() => path.join(dir, 'app.log'))
    log.write('info', 'test', 'lost')
    await log.flushed()
    assert.ok(fs.statSync(path.join(dir, 'app.log')).isDirectory())
})
