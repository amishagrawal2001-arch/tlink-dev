import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { architecturesOf, checkArchitecture, dropForeignPrebuilds, dropIntelFiles, wrongArchitecture } from './check-architecture.mjs'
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

test('looks at the Remote Desktop program and its libraries too', t => {
    const dir = scratch(t, {
        'MacOS/NexTerm': machO(INTEL_MAC),
        'Resources/extras/freerdp/mac/sdl-freerdp': machO(APPLE_MAC),
        'Resources/extras/freerdp/mac/lib/libavcodec.63.dylib': machO(APPLE_MAC),
        'Resources/extras/freerdp/mac/lib/libavutil.61.dylib': machO(INTEL_MAC),
        'Resources/extras/freerdp/mac/licenses/ffmpeg.txt': 'text',
    })
    const problems = wrongArchitecture(path.join(dir, 'MacOS/NexTerm'), path.join(dir, 'Resources'), 'x64').map(x => x.replaceAll('\\', '/')).sort()
    assert.deepEqual(problems, ['extras/freerdp/mac/lib/libavcodec.63.dylib is for arm64', 'extras/freerdp/mac/sdl-freerdp is for arm64'])
})

test('leaves files that only run on Intel Macs out of an app for Apple chips', t => {
    const javaClass = Buffer.alloc(64)
    javaClass.writeUInt32BE(0xcafebabe, 0)
    javaClass.writeUInt32BE(52, 4)
    const dir = scratch(t, {
        'MacOS/NexTerm': machO(APPLE_MAC),
        'ollama/ollama': universal(INTEL_MAC, APPLE_MAC),
        'ollama/libllama.1.0.0.dylib': machO(INTEL_MAC),
        'ollama/libggml-cpu-haswell.so': machO(INTEL_MAC),
        'ollama/old': universal(INTEL_MAC),
        'russh/russh.darwin-x64.node': machO(INTEL_MAC),
        'russh/russh.darwin-arm64.node': machO(APPLE_MAC),
        'bufferutil/prebuilds/darwin-x64/bufferutil.node': machO(INTEL_MAC),
        // Not for a Mac at all, or no program.
        'russh/russh.linux-x64-gnu.node': elf(62),
        'russh/russh.win32-x64-msvc.node': exe(0x8664),
        'some/Thing.class': javaClass,
        'some/text.txt': 'text',
        'some/empty': '',
    })
    const link = (to, name) => fs.symlinkSync(to, path.join(dir, name))
    if (process.platform !== 'win32') {
        link('libllama.1.0.0.dylib', 'ollama/libllama.1.dylib')
        link('libllama.1.dylib', 'ollama/libllama.dylib')
        link('ollama', 'ollama/kept-link')
        link('nowhere', 'ollama/broken-link')
    }
    assert.equal(dropIntelFiles(dir), 5)
    const left = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(x => !x.isDirectory())
        .map(x => path.relative(dir, path.join(x.parentPath, x.name)).replaceAll('\\', '/')).sort()
    assert.deepEqual(left.filter(x => !x.endsWith('-link')), [
        'MacOS/NexTerm', 'ollama/ollama', 'russh/russh.darwin-arm64.node', 'russh/russh.linux-x64-gnu.node',
        'russh/russh.win32-x64-msvc.node', 'some/Thing.class', 'some/empty', 'some/text.txt',
    ])
    assert.deepEqual(left.filter(x => x.endsWith('-link')), process.platform === 'win32' ? [] : ['ollama/broken-link', 'ollama/kept-link'])
    assert.ok(!fs.existsSync(path.join(dir, 'bufferutil/prebuilds/darwin-x64')), 'no empty folder is left')
    assert.equal(dropIntelFiles(dir), 0)
})

test('takes the installed Electron only for this processor', () => {
    assert.equal(installedElectron('arm64', 'arm64'), 'node_modules/electron/dist')
    assert.equal(installedElectron('x64', 'x64'), 'node_modules/electron/dist')
    assert.equal(installedElectron('x86_64', 'x64'), 'node_modules/electron/dist')
    assert.equal(installedElectron('x86_64', 'arm64'), undefined)
    assert.equal(installedElectron('arm64', 'x64'), undefined)
})

test('leaves only the ready-made parts for this system and processor', t => {
    const names = ['darwin-arm64', 'darwin-x64', 'darwin-x64+arm64', 'linux-arm', 'linux-arm64', 'linux-x64', 'win32-ia32', 'win32-x64', 'android-arm64']
    const files = Object.fromEntries(names.map(name => [`node_modules/@one/lib/prebuilds/${name}/node.node`, 'x']))
    const left = (platform, arch) => {
        const dir = scratch(t, { ...files, 'node_modules/other/linux-x64/keep.js': 'x' })
        dropForeignPrebuilds(dir, platform, arch)
        assert.ok(fs.existsSync(path.join(dir, 'node_modules/other/linux-x64/keep.js')))
        return fs.readdirSync(path.join(dir, 'node_modules/@one/lib/prebuilds')).sort()
    }
    assert.deepEqual(left('darwin', 'arm64'), ['darwin-arm64', 'darwin-x64+arm64'])
    assert.deepEqual(left('darwin', 'x64'), ['darwin-x64', 'darwin-x64+arm64'])
    assert.deepEqual(left('linux', 'x64'), ['linux-x64'])
    assert.deepEqual(left('linux', 'arm64'), ['linux-arm64'])
    assert.deepEqual(left('win32', 'x64'), ['win32-x64'])
})
