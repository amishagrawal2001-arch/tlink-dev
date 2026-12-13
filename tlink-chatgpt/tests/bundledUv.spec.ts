import * as path from 'path'

import { findBundledUvDir, pathHasProgram, uvPlatformDir, withBundledUv } from '../src/mcp/bundledUv'
import { findProgramVersion } from '../src/mcp/transports'

describe('the uv the app ships', () => {
    it('names the same folders scripts/fetch-uv.mjs fills', () => {
        expect(uvPlatformDir('darwin', 'arm64')).toBe('mac-arm64')
        expect(uvPlatformDir('darwin', 'x64')).toBe('mac-x64')
        expect(uvPlatformDir('linux', 'x64')).toBe('linux-x64')
        expect(uvPlatformDir('linux', 'arm64')).toBe('linux-arm64')
        expect(uvPlatformDir('linux', 'arm')).toBe('linux-armv7')
        expect(uvPlatformDir('win32', 'x64')).toBe('windows-x64')
        expect(uvPlatformDir('win32', 'arm64')).toBe('windows-arm64')
        expect(uvPlatformDir('freebsd', 'x64')).toBeNull()
    })

    it('finds it in the installed app first, then in the repository during development', () => {
        const files = new Set([
            path.join('/App/Resources', 'extras', 'uv', 'mac-arm64', 'uvx'),
            path.join('/repo', 'extras', 'uv', 'mac-arm64', 'uvx'),
        ])
        const exists = (file: string) => files.has(file)
        expect(findBundledUvDir({ resourcesPath: '/App/Resources', cwd: '/repo', platform: 'darwin', arch: 'arm64', exists }))
            .toBe(path.join('/App/Resources', 'extras', 'uv', 'mac-arm64'))
        // Development: Electron's own resources have no extras.
        expect(findBundledUvDir({ resourcesPath: '/electron/Resources', cwd: '/repo', platform: 'darwin', arch: 'arm64', exists }))
            .toBe(path.join('/repo', 'extras', 'uv', 'mac-arm64'))
        // Started from app/.
        expect(findBundledUvDir({ resourcesPath: '/electron/Resources', cwd: '/repo/app', platform: 'darwin', arch: 'arm64', exists }))
            .toBe(path.join('/repo/app', '..', 'extras', 'uv', 'mac-arm64'))
        // A build without it, or the other arch only.
        expect(findBundledUvDir({ resourcesPath: '/App/Resources', cwd: '/elsewhere', platform: 'darwin', arch: 'x64', exists })).toBeNull()
    })

    it('looks for uvx.exe on Windows', () => {
        const exists = (file: string) => file === path.join('C:\\App\\resources', 'extras', 'uv', 'windows-x64', 'uvx.exe')
        expect(findBundledUvDir({ resourcesPath: 'C:\\App\\resources', cwd: 'C:\\x', platform: 'win32', arch: 'x64', exists }))
            .toBe(path.join('C:\\App\\resources', 'extras', 'uv', 'windows-x64'))
    })

    it('goes last on a PATH, so a uv the user installed wins', () => {
        expect(withBundledUv('/opt/homebrew/bin:/usr/bin', '/App/uv', ':')).toBe('/opt/homebrew/bin:/usr/bin:/App/uv')
        expect(withBundledUv('/usr/bin:/App/uv', '/App/uv', ':')).toBe('/usr/bin:/App/uv')
        expect(withBundledUv('', '/App/uv', ':')).toBe('/App/uv')
        expect(withBundledUv('C:\\Windows;C:\\bin', 'C:\\App\\uv', ';')).toBe('C:\\Windows;C:\\bin;C:\\App\\uv')
        // No bundled uv: the PATH as it was.
        expect(withBundledUv('/usr/bin', null, ':')).toBe('/usr/bin')
    })

    it('tells whether a PATH has a program of its own, without running it', () => {
        const exists = (file: string) => file === path.join('/Users/me/.local/bin', 'uvx')
        expect(pathHasProgram('/usr/bin:/Users/me/.local/bin', 'uvx', { exists, delimiter: ':' })).toBe(true)
        expect(pathHasProgram('/usr/bin:/opt/homebrew/bin', 'uvx', { exists, delimiter: ':' })).toBe(false)
        const winExists = (file: string) => file === path.join('C:\\Users\\me\\.local\\bin', 'uvx.exe')
        expect(pathHasProgram('C:\\Windows;C:\\Users\\me\\.local\\bin', 'uvx', { exists: winExists, delimiter: ';' })).toBe(true)
    })

    it('a PATH without uv still finds the bundled one (when this checkout fetched it)', async () => {
        const dir = findBundledUvDir({ cwd: path.join(__dirname, '..', '..') })
        if (!dir) {
            // CI's Lint job doesn't run scripts/fetch-uv.mjs.
            return
        }
        expect(await findProgramVersion('uvx', withBundledUv('/usr/bin:/bin', dir))).toMatch(/^uvx \d+\.\d+/)
    })
})
