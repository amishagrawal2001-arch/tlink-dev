import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { differences, undecodableMethods } from './check-windows-installer.mjs'

const listing = (...methods) => ['Path = app-64.7z', 'Type = 7z', ...methods.flatMap(m => ['Path = NexTerm.exe', `Method = ${m}`]), ''].join('\r\n')

test('accepts what the installer can unpack, and folders without a method', () => {
    assert.deepEqual(undecodableMethods(listing('LZMA2:26', 'LZMA2:26 BCJ', 'Copy', '')), [])
})

test('names the filters the installer skips files for', () => {
    assert.deepEqual(undecodableMethods(listing('LZMA2:26', 'BCJ2 LZMA2:26 LZMA:20:lc0:lp2')), ['BCJ2'])
    assert.deepEqual(undecodableMethods(listing('ARM64 LZMA2:26')), ['ARM64'])
})

test('a listing without methods is an error, not a pass', () => {
    assert.throws(() => undecodableMethods('Path = app-64.7z\nType = 7z\n'), /no compression methods/)
})

test('finds files that are missing or cut short after installing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'installer-check-'))
    const [packaged, installed] = ['packaged', 'installed'].map(name => path.join(root, name))
    for (const folder of [packaged, installed]) {
        fs.mkdirSync(path.join(folder, 'resources'), { recursive: true })
        fs.writeFileSync(path.join(folder, 'resources', 'app.asar'), 'app')
    }
    fs.writeFileSync(path.join(installed, 'Uninstall NexTerm.exe'), 'only in the installed folder')
    assert.deepEqual(differences(packaged, installed), [])

    fs.writeFileSync(path.join(packaged, 'NexTerm.exe'), 'program')
    fs.writeFileSync(path.join(installed, 'resources', 'app.asar'), 'ap')
    assert.deepEqual(differences(packaged, installed).sort(), [`another size: ${path.join('resources', 'app.asar')}`, 'missing: NexTerm.exe'])
    fs.rmSync(root, { recursive: true, force: true })
})
