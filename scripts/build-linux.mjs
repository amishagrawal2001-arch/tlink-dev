#!/usr/bin/env node
/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
import { build as builder } from 'electron-builder'
import * as childProcess from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import * as url from 'url'
import * as vars from './vars.mjs'
import { getArtifactSuffix, getExtraResources, isOllamaBundleEnabled } from './bundle-ollama.mjs'
import { ensureBuiltinPlugins } from './ensure-builtin-plugins.mjs'
import { updateFeed } from './update-feed.mjs'

const __dirname = url.fileURLToPath(new URL('.', import.meta.url))

const isTag = (process.env.GITHUB_REF || '').startsWith('refs/tags/')

process.env.ARCH = (process.env.ARCH || process.arch) === 'arm' ? 'armv7l' : process.env.ARCH || process.arch

ensureBuiltinPlugins()

const bundleOllama = isOllamaBundleEnabled()
const artifactSuffix = getArtifactSuffix(bundleOllama)
const extraResources = getExtraResources(bundleOllama)

try {
    const rpmbuildReal = childProcess.execSync('command -v rpmbuild', { encoding: 'utf-8' }).trim()
    if (rpmbuildReal) {
        const wrapperPath = path.resolve(__dirname, 'rpmbuild')
        try {
            fs.chmodSync(wrapperPath, 0o755)
        } catch {}
        process.env.RPMBUILD_REAL = rpmbuildReal
        process.env.PATH = `${__dirname}:${process.env.PATH || ''}`
    }
} catch {}

const requestedLinuxArtifacts = (process.env.TLINK_LINUX_ARTIFACTS || '')
    .split(',')
    .map(x => x.trim())
    .filter(Boolean)

// Default to AppImage only — runs on every distro without root,
// no package-manager coupling. deb/rpm/pacman/tar.gz produced a flood
// of near-duplicate assets per release (5 formats × 3 arches = 15) for
// one actual binary; most Linux users reach for AppImage or install
// from source anyway. Set TLINK_LINUX_ARTIFACTS=deb,appimage (etc.)
// to override per-release when a distro-native package is needed.
const linuxTargets = requestedLinuxArtifacts.length ? requestedLinuxArtifacts : ['appimage']

// Remove nested .bin symlink directories to prevent EEXIST errors during packaging
const repoRoot = path.resolve(__dirname, '..')
function removeNestedBinDirs (baseDir) {
    if (!fs.existsSync(baseDir)) return
    function walk (dir) {
        let entries
        try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
        for (const e of entries) {
            const full = path.join(dir, e.name)
            if (e.isDirectory()) {
                if (e.name === '.bin' && dir.endsWith('node_modules')) {
                    fs.rmSync(full, { recursive: true, force: true })
                } else {
                    walk(full)
                }
            }
        }
    }
    walk(baseDir)
}
removeNestedBinDirs(path.join(repoRoot, 'app', 'node_modules'))
removeNestedBinDirs(path.join(repoRoot, 'build', 'builtin-plugins'))

builder({
    dir: true,
    linux: linuxTargets,
    armv7l: process.env.ARCH === 'armv7l',
    arm64: process.env.ARCH === 'arm64',
    config: {
        electronDist: vars.installedElectron(),
        npmRebuild: false,
        extraMetadata: {
            version: vars.version,
        },
        ...(extraResources ? { extraResources } : {}),
        linux: {
            artifactName: `tlink-Nexterm-\${version}-linux-\${arch}${artifactSuffix}.\${ext}`,
        },
        // The update feed installed apps check (see update-feed.mjs).
        publish: updateFeed({
            platform: 'linux',
            arch: process.env.ARCH ?? process.arch,
            ollama: bundleOllama,
            keygenConfig: vars.keygenConfig,
            keygenToken: process.env.KEYGEN_TOKEN,
        }),
    },
    publish: (process.env.KEYGEN_TOKEN && isTag) ? 'always' : 'never',
}).catch(e => {
    console.error(e)
    process.exit(1)
})
