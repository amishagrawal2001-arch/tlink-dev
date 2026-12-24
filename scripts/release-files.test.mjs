import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { check, expectedFiles, feeds } from './release-files.mjs'

const V = '9.8.7'

function release (t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-files-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    for (const name of expectedFiles(V)) {fs.writeFileSync(path.join(dir, name), `content of ${name}`)}
    for (const [feed, installer] of feeds(V)) {
        const data = fs.readFileSync(path.join(dir, installer))
        const sha = crypto.createHash('sha512').update(data).digest('base64')
        fs.writeFileSync(path.join(dir, feed), `version: ${V}\nfiles:\n  - url: ${installer}\n    sha512: ${sha}\n    size: ${data.length}\npath: ${installer}\nsha512: ${sha}\nreleaseDate: '2026-12-24T00:00:00.000Z'\n`)
    }
    return dir
}

test('a complete release has 32 files and no problems', t => {
    assert.equal(expectedFiles(V).length, 32)
    assert.equal(new Set(expectedFiles(V)).size, 32)
    assert.deepEqual(check(release(t)), { version: V, problems: [], extra: [] })
})

test('a missing, an empty and an additional file are named', t => {
    const dir = release(t)
    fs.rmSync(path.join(dir, `tlink-Nexterm-${V}-setup-arm64.exe`))
    fs.writeFileSync(path.join(dir, `tlink-Nexterm-${V}-macos-arm64.changes.pack`), '')
    fs.writeFileSync(path.join(dir, 'extra.zip'), 'x')
    const { problems, extra } = check(dir)
    assert.deepEqual(problems, [`missing: tlink-Nexterm-${V}-setup-arm64.exe`, `empty: tlink-Nexterm-${V}-macos-arm64.changes.pack`])
    assert.deepEqual(extra, ['extra.zip'])
})

test('a feed that does not match its installer is named', t => {
    const dir = release(t)
    fs.appendFileSync(path.join(dir, `tlink-Nexterm-${V}-linux-x86_64.AppImage`), 'changed')
    const { problems } = check(dir)
    assert.equal(problems.length, 2)
    assert.match(problems[0], /^latest-linux\.yml: size/)
    assert.match(problems[1], /^latest-linux\.yml: sha512/)
})

test('a feed that names the other variant is an error', t => {
    const dir = release(t)
    fs.copyFileSync(path.join(dir, 'latest-x64-ollama.yml'), path.join(dir, 'latest-x64.yml'))
    assert.match(check(dir).problems[0], /^latest-x64\.yml: file is .*-ollama\.exe/)
})

test('files of two versions, or none, are an error', t => {
    const dir = release(t)
    fs.writeFileSync(path.join(dir, 'tlink-Nexterm-9.8.6-macos-x64.dmg'), 'x')
    assert.match(check(dir).problems[0], /found 2/)
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'release-files-'))
    t.after(() => fs.rmSync(empty, { recursive: true, force: true }))
    assert.match(check(empty).problems[0], /found 0/)
})
