import {
    dockerDesktopInstallCommand,
    dockerDesktopStartCommand,
    dockerFailureHint,
    dockerInfoProbeCommand,
    escapeForPowerShellSingleQuote,
    HOMEBREW_TABBY_SERVICE_MARKER,
    homebrewTabbyServiceLines,
    isDockerCliMissing,
    isMacBrewServiceStartFailure,
    quoteForPosixShell,
    tabbyDownloadCommand,
    tabbyRestartCommand,
    tabbyStartCommand,
    tabbyStopCommand,
    tailOutput,
} from '../src/utils/tabby-commands.utils'

const serve = (platform: string, arm64 = true) => ({ platform, arm64, completionModel: "Star'Coder-1B", chatModel: 'Qwen2-1.5B-Instruct' })

describe('quoting', () => {
    test('POSIX single quotes survive a quote inside', () => {
        expect(quoteForPosixShell("it's")).toBe(`'it'\\''s'`)
    })
    test('PowerShell doubles single quotes', () => {
        expect(escapeForPowerShellSingleQuote("it's")).toBe("it''s")
    })
})

describe('Tabby start / restart / stop', () => {
    test('macOS: hands over to the Homebrew service if it runs, else serves on 8080 with Metal on Apple silicon', () => {
        const start = tabbyStartCommand(serve('darwin'))
        expect(start).toContain(HOMEBREW_TABBY_SERVICE_MARKER)
        expect(start).toContain('launchctl kickstart "$TABBY_JOB"')
        expect(start).toContain(`--model 'Star'\\''Coder-1B' --chat-model 'Qwen2-1.5B-Instruct'`)
        expect(start).toContain('--device metal --chat-device metal')
        expect(tabbyStartCommand(serve('darwin', false))).toContain('--device cpu --chat-device cpu')
    })

    test('macOS restart kicks the service with -k; stop boots it out and kills a direct one', () => {
        expect(tabbyRestartCommand(serve('darwin'))).toContain('launchctl kickstart -k "$TABBY_JOB"')
        const stop = tabbyStopCommand('darwin')
        expect(stop).toContain('launchctl bootout "$TABBY_JOB"')
        expect(stop).toContain('pkill -f "tabby serve"')
        expect(homebrewTabbyServiceLines('stop').join('\n')).not.toContain('kickstart')
    })

    test('Windows: PowerShell, CPU, models quoted for PowerShell', () => {
        const start = tabbyStartCommand(serve('win32'))
        expect(start.startsWith('powershell -NoProfile')).toBe(true)
        expect(start).toContain("--model Star''Coder-1B")
        expect(tabbyRestartCommand(serve('win32'))).toContain('Restarted Tabby')
        expect(tabbyStopCommand('win32')).toContain('Stop-Process')
    })

    test('other platforms are told to manage Tabby themselves', () => {
        expect(() => tabbyStartCommand(serve('linux'))).toThrow('Start Tabby manually')
        expect(() => tabbyRestartCommand(serve('linux'))).toThrow('Restart Tabby manually')
        expect(() => tabbyStopCommand('linux')).toThrow('Stop Tabby manually')
    })

    test('download quotes the model id for the shell it runs in', () => {
        expect(tabbyDownloadCommand('darwin', "a'b")).toContain(`download --model 'a'\\''b'`)
        expect(tabbyDownloadCommand('win32', "a'b")).toContain("download --model 'a''b'")
    })
})

describe('Docker', () => {
    test('commands per platform', () => {
        expect(dockerInfoProbeCommand('darwin')).toContain('/Applications/Docker.app/Contents/Resources/bin/docker')
        expect(dockerInfoProbeCommand('win32').startsWith('powershell')).toBe(true)
        expect(dockerDesktopInstallCommand('darwin')).toBe('brew install --cask docker')
        expect(dockerDesktopInstallCommand('linux')).toBeNull()
        expect(dockerDesktopStartCommand('darwin')).toBe('open -ga Docker')
        expect(dockerDesktopStartCommand('linux')).toBeNull()
    })

    test('failure output → a hint the user can act on', () => {
        expect(dockerFailureHint('docker: command not found')).toMatch(/^Docker CLI is not installed/)
        expect(dockerFailureHint('no matching manifest for linux/arm64')).toMatch(/linux\/amd64/)
        expect(dockerFailureHint('cuda: cannot open shared object file')).toMatch(/CUDA/)
        expect(dockerFailureHint('Cannot connect to the Docker daemon')).toMatch(/not running/)
        expect(dockerFailureHint('docker.sock connection refused')).toMatch(/not running/)
        expect(dockerFailureHint('permission denied /var/run/docker.sock')).toMatch(/denied/)
        expect(dockerFailureHint('all good')).toBeNull()
        expect(isDockerCliMissing('docker CLI not found')).toBe(true)
        expect(isDockerCliMissing('all good')).toBe(false)
    })

    test('a Homebrew-service failure is recognised', () => {
        expect(isMacBrewServiceStartFailure('Error: homebrew.mxcl.tabby.plist exited with 5')).toBe(true)
        expect(isMacBrewServiceStartFailure('brew services start tabby failed')).toBe(true)
        expect(isMacBrewServiceStartFailure('all good')).toBe(false)
    })
})

describe('tailOutput', () => {
    test('last non-empty lines, trimmed', () => {
        expect(tailOutput('a\n\n b \nc', 2)).toBe('b\nc')
        expect(tailOutput('  ')).toBe('')
        expect(tailOutput('x'.repeat(700)).length).toBe(600)
    })
})
