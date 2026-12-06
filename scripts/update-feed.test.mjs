// node --test scripts/update-feed.test.mjs
// The update file each build's app asks for (electron-updater's generic
// provider, given the channel electron-builder writes into app-update.yml)
// must be the file electron-builder writes for that build.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { RELEASES_DOWNLOAD_URL, updateChannel, updateFeed } from './update-feed.mjs'

const require = createRequire(import.meta.url)
const { GenericProvider } = require('../app/node_modules/electron-updater/out/providers/GenericProvider.js')

/** The file electron-builder writes: `${channel}${-linux}${arch suffix}.yml` (app-builder-lib updateInfoBuilder). */
function builderUpdateFile (platform, arch, channel) {
    if (platform === 'win32') {
        return `${channel}.yml`
    }
    const archSuffix = arch === 'x64' ? '' : arch === 'armv7l' ? '-arm' : `-${arch}`
    return `${channel}-linux${archSuffix}.yml`
}

/** The file the installed app asks for. */
function appUpdateFile (platform, arch, channel) {
    process.env.TEST_UPDATER_ARCH = arch === 'armv7l' ? 'arm' : arch  // process.arch on that machine
    const provider = new GenericProvider({ provider: 'generic', url: RELEASES_DOWNLOAD_URL, channel }, { channel: null, isAddNoCacheQuery: false }, { platform, executor: {} })
    return `${provider.channel}.yml`
}

const builds = [
    ...['x64', 'arm64'].map(arch => ['win32', arch]),
    ...['x64', 'arm64', 'armv7l'].map(arch => ['linux', arch]),
].flatMap(([platform, arch]) => [false, true].map(ollama => ({ platform, arch, ollama })))

test('each build\'s app asks for the update file that build writes', () => {
    for (const build of builds) {
        const channel = updateChannel(build)
        assert.equal(appUpdateFile(build.platform, build.arch, channel), builderUpdateFile(build.platform, build.arch, channel), JSON.stringify(build))
    }
})

test('no two builds share an update file (they all go into one release)', () => {
    const files = builds.map(b => builderUpdateFile(b.platform, b.arch, updateChannel(b)))
    assert.equal(new Set(files).size, files.length)
})

test('the feed is this repo\'s latest release, unless Keygen is configured', () => {
    assert.deepEqual(updateFeed({ platform: 'win32', arch: 'x64', ollama: true }), [{ provider: 'generic', url: RELEASES_DOWNLOAD_URL, channel: 'latest-x64-ollama' }])
    const keygen = { provider: 'keygen' }
    assert.deepEqual(updateFeed({ platform: 'linux', arch: 'arm64', ollama: false, keygenConfig: keygen, keygenToken: 't' }), [keygen, { provider: 'github', channel: 'latest-arm64' }])
})
