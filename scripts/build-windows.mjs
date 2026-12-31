#!/usr/bin/env node
/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
import { build as builder } from 'electron-builder'
import * as vars from './vars.mjs'
import { execSync } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import * as url from 'url'
import { getArtifactSuffix, getExtraResources, isOllamaBundleEnabled } from './bundle-ollama.mjs'
import { ensureBuiltinPlugins } from './ensure-builtin-plugins.mjs'
import { updateFeed } from './update-feed.mjs'

const __dirname = url.fileURLToPath(new URL('.', import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

const isTag = (process.env.GITHUB_REF || process.env.BUILD_SOURCEBRANCH || '').startsWith('refs/tags/')
const keypair = process.env.SM_KEYPAIR_ALIAS

process.env.ARCH = process.env.ARCH || process.arch

console.log('Signing enabled:', !!keypair)

// CI runs this script twice per tag build: once as "Build and sign
// packages" (continue-on-error) and once as "Build packages without
// signing". If the first call fails late, electron-builder's partial
// dist/ output (symlinks and unpacked trees) collides with the second
// call and the fallback dies before it can produce installers. Wipe
// the dist dir so each run starts clean. Mirrors the same pattern in
// scripts/build-macos.mjs.
const distDir = path.join(repoRoot, 'dist')
if (fs.existsSync(distDir)) {
    fs.rmSync(distDir, { recursive: true, force: true })
}

ensureBuiltinPlugins()

const bundleOllama = isOllamaBundleEnabled()
const artifactSuffix = getArtifactSuffix(bundleOllama)
const extraResources = getExtraResources(bundleOllama)

const requestedWindowsArtifacts = (process.env.TLINK_WINDOWS_ARTIFACTS || '')
    .split(',')
    .map(x => x.trim())
    .filter(Boolean)

// Default to NSIS installer only — the installer handles both install
// and uninstall flows, and allowToChangeInstallationDirectory already
// covers the "install anywhere" use case the portable zip used to. The
// portable zip was duplicate packaging of the same binary. Set
// TLINK_WINDOWS_ARTIFACTS=nsis,zip to re-enable both when a release
// genuinely needs a no-installer portable build.
const windowsTargets = requestedWindowsArtifacts.length ? requestedWindowsArtifacts : ['nsis']

// Remove nested .bin symlink directories to prevent EEXIST errors during packaging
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
    win: windowsTargets,
    arm64: process.env.ARCH === 'arm64',
    config: {
        electronDist: vars.installedElectron(),
        extraMetadata: {
            version: vars.version,
        },
        ...(extraResources ? { extraResources } : {}),
        // The update feed installed apps check (see update-feed.mjs).
        publish: updateFeed({
            platform: 'win32',
            arch: process.env.ARCH ?? process.arch,
            ollama: bundleOllama,
            keygenConfig: vars.keygenConfig,
            keygenToken: process.env.KEYGEN_TOKEN,
        }),
        forceCodeSigning: false,
        win: {
            artifactName: `tlink-Nexterm-\${version}-portable-\${arch}${artifactSuffix}.\${ext}`,
            // No SM_KEYPAIR_ALIAS → no real signing creds. electron-builder
            // still tries ad-hoc signtool.exe calls on every .exe, which
            // triggers Defender scans and locks files; concurrent copyfile
            // of unrelated resources (e.g. monaco workers, fish/mac/fish)
            // then dies with EBUSY and no installers ship. A no-op sign
            // function skips the signtool invocation entirely.
            signtoolOptions: keypair ? {
                certificateSha1: process.env.SM_CODE_SIGNING_CERT_SHA1_HASH,
                publisherName: process.env.SM_PUBLISHER_NAME,
                signingHashAlgorithms: ['sha256'],
                sign: async function (configuration) {
                    console.log('Signing', configuration)
                    if (configuration.path) {
                        try {
                            const cmd = `smctl sign --keypair-alias=${keypair} --input "${String(configuration.path)}"`
                            console.log(cmd)
                            const out = execSync(cmd)
                            if (out.toString().includes('FAILED')) {
                                throw new Error(out.toString())
                            }
                            console.log(out.toString())
                        } catch (e) {
                            console.error(`Failed to sign ${configuration.path}`)
                            if (e.stdout) {
                                console.error('stdout:', e.stdout.toString())
                            }
                            if (e.stderr) {
                                console.error('stderr:', e.stderr.toString())
                            }
                            console.error(e)
                            process.exit(1)
                        }
                    }
                },
            } : {
                sign: async () => { /* unsigned build: no-op */ },
            },
        },
        nsis: {
            artifactName: `tlink-Nexterm-\${version}-setup-\${arch}${artifactSuffix}.\${ext}`,
        },
    },

    publish: (process.env.KEYGEN_TOKEN && isTag) ? 'always' : 'never',
}).catch(e => {
    console.error(e)
    process.exit(1)
})
