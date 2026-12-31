import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { architecturesOf, checkArchitecture, wrongArchitecture } from './check-architecture.mjs'
import { installedElectron } from './vars.mjs'

function machO (cpu) {
    const file = Buffer.alloc(64)
    file.writeUInt32LE(0xfeedfacf, 0)
    file.writeUInt32LE(cpu, 4)
    return file
}

function elf (machine) {
    const file = Buffer.alloc(64)
    file.write('\x7fELF', 0, 'latin1')
    file.writeUInt16LE(machine, 18)
    return file
}

function exe (machine) {
    const file = Buffer.alloc(256)
    file.write('MZ', 0, 'latin1')
    file.writeUInt32LE(0x80, 0x3c)
    file.write('PE\0\0', 0x80, 'latin1')
    file.writeUInt16LE(machine, 0x84)
    return file
}

function universal (...cpus) {
    const file = Buffer.alloc(128)
    file.writeUInt32BE(0xcafebabe, 0)
    file.writeUInt32BE(cpus.length, 4)
    cpus.forEach((cpu, i) => file.writeUInt32BE(cpu, 8 + i * 20))
    return file
}

const INTEL_MAC = 0x01000007
const APPLE_MAC = 0x0100000c

function scratch (t, files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'architecture-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
        fs.writeFileSync(path.join(dir, name), content)
    }
    return dir
}

test('reads the processor from the programs of each system', t => {
    const dir = scratch(t, {
        intelMac: machO(INTEL_MAC), appleMac: machO(APPLE_MAC), both: universal(INTEL_MAC, APPLE_MAC),
        linux: elf(62), linuxArm: elf(183), windows: exe(0x8664), windowsArm: exe(0xaa64),
        text: 'not a program', empty: '',
    })
    const read = name => architecturesOf(path.join(dir, name))
    assert.deepEqual(read('intelMac'), ['x64'])
    assert.deepEqual(read('appleMac'), ['arm64'])
    assert.deepEqual(read('both'), ['x64', 'arm64'])
    assert.deepEqual(read('linux'), ['x64'])
    assert.deepEqual(read('linuxArm'), ['arm64'])
    assert.deepEqual(read('windows'), ['x64'])
    assert.deepEqual(read('windowsArm'), ['arm64'])
    assert.deepEqual(read('text'), [])
    assert.deepEqual(read('empty'), [])
})

test('names what is for another processor, and only what the app loads', t => {
    const dir = scratch(t, {
        'MacOS/NexTerm': machO(APPLE_MAC),
        'Resources/node_modules/pty/build/Release/pty.node': machO(INTEL_MAC),
        'Resources/node_modules/keytar/build/Release/keytar.node': machO(APPLE_MAC),
        'Resources/node_modules/serial/prebuilds/linux-arm64/node.napi.node': elf(183),
    })
    const problems = wrongArchitecture(path.join(dir, 'MacOS/NexTerm'), path.join(dir, 'Resources'), 'x64').map(x => x.replaceAll('\\', '/'))
    assert.deepEqual(problems, ['../MacOS/NexTerm is for arm64', 'node_modules/keytar/build/Release/keytar.node is for arm64'])
    assert.throws(() => checkArchitecture(path.join(dir, 'MacOS/NexTerm'), path.join(dir, 'Resources'), 'x64'), /The package is for x64, but \(2\)/)
})

test('takes the installed Electron only for this processor', () => {
    assert.equal(installedElectron('arm64', 'arm64'), 'node_modules/electron/dist')
    assert.equal(installedElectron('x64', 'x64'), 'node_modules/electron/dist')
    assert.equal(installedElectron('x86_64', 'x64'), 'node_modules/electron/dist')
    assert.equal(installedElectron('x86_64', 'arm64'), undefined)
    assert.equal(installedElectron('arm64', 'x64'), undefined)
})
