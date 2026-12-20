// Where installed apps look for updates (electron-builder `publish` config).
//
// Releases live on this repo's GitHub Releases. electron-updater's own
// GitHub provider always asks for `latest.yml` (`latest-linux.yml` on
// Linux), but each release carries several builds that would all write
// that one file: Windows x64 and arm64 (electron-builder names Windows
// update files without the architecture), and an Ollama and a lean
// variant of every build. So builds use the generic provider on the
// latest release's downloads, with one channel per architecture and
// variant:
//
//   Windows  latest-x64.yml, latest-arm64-ollama.yml, ...
//   Linux    latest-linux.yml, latest-ollama-linux-arm64.yml, ...
//            (electron-builder adds -linux and the architecture itself)
//
// electron-builder writes the channel into the app's app-update.yml, and
// electron-updater's generic provider asks for exactly that file.
// macOS builds get no feed (electron-updater installs only Developer ID-signed
// apps there): they download the release's dmg themselves (app/lib/macUpdate.ts).
// No 32-bit ARM Linux builds since Electron 44; installed armv7l apps keep
// asking for latest[-ollama]-linux-arm.yml, find none and stay as they are.

export const RELEASES_DOWNLOAD_URL = 'https://github.com/amishagrawal2001-arch/tlink-dev/releases/latest/download'

/**
 * @param {{ platform: 'win32' | 'linux', arch: string, ollama: boolean }} build
 * @returns {string} the update channel for this build
 */
export function updateChannel ({ platform, arch, ollama }) {
    const variant = ollama ? '-ollama' : ''
    // Linux update files already carry the architecture; Windows ones don't.
    return platform === 'win32' ? `latest-${arch}${variant}` : `latest${variant}`
}

/**
 * The `publish` config for a Windows or Linux build. With KEYGEN_TOKEN set,
 * the Keygen feed CI used to publish to (unchanged).
 */
export function updateFeed ({ platform, arch, ollama, keygenConfig, keygenToken }) {
    if (keygenToken) {
        return [
            keygenConfig,
            { provider: 'github', channel: `latest-${arch}` },
        ]
    }
    return [{
        provider: 'generic',
        url: RELEASES_DOWNLOAD_URL,
        channel: updateChannel({ platform, arch, ollama }),
    }]
}

// `node scripts/update-feed.mjs`: print every build's channel and update file.
if (import.meta.url === `file://${process.argv[1]}`) {
    const updateFile = (platform, arch, channel) => platform === 'win32'
        ? `${channel}.yml`
        : `${channel}-linux${arch === 'x64' ? '' : `-${arch}`}.yml`
    for (const [platform, archs] of [['win32', ['x64', 'arm64']], ['linux', ['x64', 'arm64']]]) {
        for (const arch of archs) {
            for (const ollama of [false, true]) {
                const channel = updateChannel({ platform, arch, ollama })
                console.log(`${platform.padEnd(6)} ${arch.padEnd(7)} ${ollama ? 'ollama' : 'lean  '}  ${updateFile(platform, arch, channel)}`)
            }
        }
    }
}
