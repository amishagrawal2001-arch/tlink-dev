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
    isWindowsTabbyMissing,
    quoteForPosixShell,
    DEFAULT_TABBY_CHAT_MODEL,
    DEFAULT_TABBY_COMPLETION_MODEL,
    tabbyDockerRunCommand,
    tabbyDownloadCommand,
    tabbyInstallSystemFor,
    tabbyLinuxInstallCommand,
    tabbyLinuxStartCommand,
    tabbyMacStartCommand,
    tabbyRestartCommand,
    tabbyWindowsInstallCommand,
    tabbyWindowsInstallScript,
    TABBY_DOCKER_MARKER,
    tabbyStartCommand,
    tabbyStopCommand,
    WINDOWS_STOP_TABBY_MODEL_SERVERS,
    WINDOWS_STOP_TABBY_SERVER,
    tailOutput,
    WINDOWS_FIND_TABBY,
    WINDOWS_TABBY_MISSING_MARKER,
} from '../src/utils/tabby-commands.utils'

const serve = (platform: string, arm64 = true) => ({ platform, arm64, completionModel: "Star'Coder-1B", chatModel: 'Qwen2-1.5B-Instruct', dataFolder: platform === 'win32' ? "C:\\Users\\o'brien\\.tlinkAI" : "/Users/o'brien/.tlinkAI" })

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
        expect(tabbyRestartCommand(serve('win32'))).toContain('Restarted the AI server')
        expect(tabbyStopCommand('win32')).toContain('Stop-Process')
    })

    it('Windows: Stop and Restart end the AI server\'s model servers, and only those (Ollama runs llama-server.exe too)', () => {
        for (const command of [tabbyStopCommand('win32'), tabbyRestartCommand(serve('win32'))]) {
            expect(command).toContain(WINDOWS_STOP_TABBY_MODEL_SERVERS)
            expect(command).not.toContain('Get-Process llama-server')
        }
        expect(WINDOWS_STOP_TABBY_MODEL_SERVERS).toContain("$_.CommandLine -like '*.tlinkAI?models?*'")
        expect(WINDOWS_STOP_TABBY_MODEL_SERVERS).toContain("$_.CommandLine -like '*.tabby?models?*'")
        expect(WINDOWS_STOP_TABBY_MODEL_SERVERS).not.toContain('"')
        // Restart: tabby.exe first, then its model servers, then the new server.
        const restart = tabbyRestartCommand(serve('win32'))
        expect(restart.indexOf(WINDOWS_STOP_TABBY_SERVER)).toBeGreaterThan(-1)
        expect(restart.indexOf(WINDOWS_STOP_TABBY_SERVER)).toBeLessThan(restart.indexOf(WINDOWS_STOP_TABBY_MODEL_SERVERS))
        expect(restart.indexOf(WINDOWS_STOP_TABBY_MODEL_SERVERS)).toBeLessThan(restart.indexOf('Start-Process'))
    })

    test('chat passed on to your own model server: no --chat-model, which would override config.toml', () => {
        const fromConfig = { ...serve('darwin'), chatFromConfig: true }
        for (const command of [tabbyStartCommand(fromConfig), tabbyRestartCommand(fromConfig)]) {
            expect(command).toContain(`--model 'Star'\\''Coder-1B' --host 127.0.0.1 --port 8080 --device metal >`)
            expect(command).not.toContain('--chat-')
        }
        const windows = { ...serve('win32'), chatFromConfig: true }
        for (const command of [tabbyStartCommand(windows), tabbyRestartCommand(windows)]) {
            expect(command).toContain("$serveArgs='serve --model Star''Coder-1B --host 127.0.0.1 --port 8080 --device cpu'")
        }
        expect(tabbyStartCommand(serve('win32'))).toContain("$serveArgs='serve --model Star''Coder-1B --chat-model Qwen2-1.5B-Instruct --chat-device cpu --host 127.0.0.1 --port 8080 --device cpu'")
    })

    test('Windows finds tabby.exe on PATH, else where Install via NexTerm (Windows package) unpacked it', () => {
        const commands = [
            tabbyStartCommand(serve('win32')),
            tabbyRestartCommand(serve('win32')),
            tabbyDownloadCommand('win32', 'StarCoder-1B', 'C:\\Users\\a\\.tlinkAI'),
        ]
        for (const command of commands) {
            expect(command).toContain(WINDOWS_FIND_TABBY)
            expect(command).not.toContain('tabby binary not found in PATH')
            expect(command).not.toContain('throw')
            expect(command).not.toContain('$tabby.Source')
        }
        expect(commands[0]).toContain('Start-Process -FilePath $tabby -ArgumentList $serveArgs')
        expect(commands[2]).toContain("& $tabby download --model 'StarCoder-1B'")
        // The install command's folder, whichever way its backslashes are written.
        const folder = (command: string) => /Join-Path \$env:LOCALAPPDATA '([^']+)'/.exec(command)?.[1].replace(/\\+/g, '\\')
        expect(folder(WINDOWS_FIND_TABBY)).toBe('Tlink\\Tabby')
        expect(folder(tabbyWindowsInstallCommand({ completionModel: 'StarCoder-1B', chatModel: 'Qwen2-1.5B-Instruct' }))).toBe('Tlink\\Tabby')
        // Neither: a marker and exit 1, not a PowerShell error record.
        expect(WINDOWS_FIND_TABBY).toContain(`Write-Output '${WINDOWS_TABBY_MISSING_MARKER}'; exit 1`)
        expect(isWindowsTabbyMissing(`${WINDOWS_TABBY_MISSING_MARKER}\r\n`)).toBe(true)
        expect(isWindowsTabbyMissing('Started the AI server: C:\\tabby.exe')).toBe(false)
        expect(isWindowsTabbyMissing('')).toBe(false)
    })

    test('the server runs with its data in the folder it is given (TABBY_ROOT), quoted for the shell', () => {
        const mac = tabbyStartCommand(serve('darwin'))
        expect(mac).toContain(`TABBY_DATA='/Users/o'\\''brien/.tlinkAI'`)
        expect(mac).toContain('mkdir -p "$TABBY_DATA"')
        expect(mac).toContain('TABBY_ROOT="$TABBY_DATA" nohup "$TABBY_BIN" serve')
        expect(mac).toContain('> "$TABBY_DATA/tlink-tabby.log"')
        expect(mac).not.toContain('$HOME/.tabby"')
        // Model servers started before the folder moved have ~/.tabby paths: those stop too,
        // and models from any registry (not only TabbyML/).
        for (const command of [mac, tabbyStopCommand('darwin'), tabbyStartCommand(serve('linux')), tabbyStopCommand('linux')]) {
            expect(command).toContain('pkill -f "llama-server -m $HOME/.tlinkAI/models/"')
            expect(command).toContain('pkill -f "llama-server -m $HOME/.tabby/models/"')
        }
        expect(tabbyDownloadCommand('darwin', 'StarCoder-1B', '/Users/a/.tabby')).toContain(`TABBY_ROOT='/Users/a/.tabby' "$TABBY_BIN" download --model 'StarCoder-1B'`)

        for (const command of [tabbyStartCommand(serve('win32')), tabbyRestartCommand(serve('win32'))]) {
            expect(command).toContain("$env:TABBY_ROOT='C:\\Users\\o''brien\\.tlinkAI'; $serveArgs=")
        }
        expect(tabbyDownloadCommand('win32', 'StarCoder-1B', 'C:\\Users\\a\\.tabby')).toContain("$env:TABBY_ROOT='C:\\Users\\a\\.tabby'; & $tabby download")
    })

    test('Linux: a Docker install\'s container first, else the server from Install by hand (~/tabby) or PATH', () => {
        const start = tabbyStartCommand(serve('linux', false))
        const docker = 'if command -v docker >/dev/null 2>&1 && docker container inspect tabby >/dev/null 2>&1; then docker start tabby'
        expect(start.startsWith(docker)).toBe(true)
        expect(start).toContain(`echo "${TABBY_DOCKER_MARKER}"; exit $?; fi`)
        expect(start).toContain('if [ -z "$TABBY_BIN" ] && [ -x "$HOME/tabby/tabby" ]; then TABBY_BIN="$HOME/tabby/tabby"; fi')
        expect(start).toContain(`if [ -z "$TABBY_BIN" ]; then echo "${WINDOWS_TABBY_MISSING_MARKER}"; exit 1; fi`)
        expect(start).toContain('TABBY_ROOT="$TABBY_DATA" nohup "$TABBY_BIN" serve')
        expect(start).toContain('--device cpu --chat-device cpu')
        expect(start).not.toContain('launchctl')
        expect(tabbyStartCommand({ ...serve('linux', false), nvidia: true })).toContain('--device cuda --chat-device cuda')
        expect(tabbyRestartCommand(serve('linux', false))).toContain('then docker restart tabby')
        const stop = tabbyStopCommand('linux')
        expect(stop).toContain('then docker stop tabby')
        expect(stop).toContain('pkill -f "tabby serve"')
        expect(stop).not.toContain('launchctl')
        // A model downloads with the server in the container, into its /data (~/.tlinkAI here).
        expect(tabbyDownloadCommand('linux', "a'b", '/home/a/.tlinkAI')).toContain(`then docker exec tabby tabby download --model 'a'\\''b'; exit $?; fi`)
        expect(tabbyDownloadCommand('darwin', 'StarCoder-1B', '/Users/a/.tlinkAI')).not.toContain('docker')
    })

    test('local starts are reached only from this computer', () => {
        for (const command of [tabbyStartCommand(serve('darwin')), tabbyStartCommand(serve('linux')), tabbyStartCommand(serve('win32')), tabbyRestartCommand(serve('win32'))]) {
            expect(command).toContain('--host 127.0.0.1')
            expect(command).not.toContain('0.0.0.0')
        }
    })

    test('Start waits for port 8080 to free; Restart fails if something else still has it', () => {
        const start = tabbyStartCommand(serve('darwin'))
        expect(start).toContain('for i in 1 2 3 4 5 6 7 8 9 10; do port_busy || break; sleep 1; done')
        expect(start).toContain('if port_busy; then echo "tabby already listening on 8080"; exit 0; fi')
        const restart = tabbyRestartCommand(serve('darwin'))
        expect(restart).toContain('if port_busy; then echo "Port 8080 is still in use after stopping the AI server: another program has it."; exit 1; fi')
        expect(restart).not.toContain('tabby already listening')
        // The wait comes after the stop.
        expect(restart.indexOf('pkill -f "tabby serve"')).toBeLessThan(restart.indexOf('port_busy ||'))
    })

    test('macOS after a failed Homebrew service: the same start, without the service', () => {
        const direct = tabbyStartCommand({ ...serve('darwin'), direct: true })
        expect(direct).not.toContain('launchctl')
        expect(direct).toContain('--device metal --chat-device metal')
        expect(direct).toContain('--host 127.0.0.1')
    })

    test('Windows: Stop and Restart end the AI server (tabby.exe serve), not every tabby.exe, and a Docker install\'s container', () => {
        for (const command of [tabbyStopCommand('win32'), tabbyRestartCommand(serve('win32'))]) {
            expect(command).toContain(WINDOWS_STOP_TABBY_SERVER)
            expect(command).not.toContain('Get-Process tabby')
            expect(command).toContain('& $docker container inspect tabby *> $null')
        }
        expect(WINDOWS_STOP_TABBY_SERVER).toContain("$_.Name -eq 'tabby.exe' -and ($_.CommandLine -like '* serve *'")
        expect(WINDOWS_STOP_TABBY_SERVER).not.toContain('"')
        expect(tabbyStartCommand(serve('win32'))).toContain('& $docker start tabby')
        expect(tabbyDownloadCommand('win32', 'StarCoder-1B', 'C:\\Users\\a\\.tlinkAI')).toContain("& $docker exec tabby tabby download --model 'StarCoder-1B'; exit $LASTEXITCODE")
    })

    test('download quotes the model id for the shell it runs in', () => {
        expect(tabbyDownloadCommand('darwin', "a'b", '/Users/a/.tlinkAI')).toContain(`download --model 'a'\\''b'`)
        expect(tabbyDownloadCommand('win32', "a'b", 'C:\\Users\\a\\.tlinkAI')).toContain("download --model 'a''b'")
    })
})

describe('Docker', () => {
    test('commands per platform', () => {
        expect(dockerInfoProbeCommand('darwin')).toContain('/Applications/Docker.app/Contents/Resources/bin/docker')
        expect(dockerInfoProbeCommand('win32').startsWith('powershell')).toBe(true)
        // Windows: the folders are worked out by PowerShell; in single quotes, $Env:ProgramFiles was never filled in.
        for (const command of [dockerInfoProbeCommand('win32'), dockerDesktopStartCommand('win32') as string]) {
            expect(command).toContain('(Join-Path $env:ProgramFiles ')
            expect(command).not.toMatch(/'\$Env:/i)
        }
        expect(dockerDesktopStartCommand('win32')).toContain("(Join-Path $env:LOCALAPPDATA 'Programs\\Docker\\Docker\\Docker Desktop.exe')")
        expect(dockerDesktopInstallCommand('darwin')).toBe('brew install --cask docker')
        expect(dockerDesktopInstallCommand('linux')).toBeNull()
        expect(dockerDesktopStartCommand('darwin')).toBe('open -ga Docker')
        expect(dockerDesktopStartCommand('linux')).toBeNull()
    })

    test('failure output → a hint the user can act on', () => {
        expect(dockerFailureHint('docker: command not found')).toMatch(/^Docker CLI is not installed/)
        expect(dockerFailureHint('no matching manifest for linux/arm64')).toMatch(/x86-64 only/)
        expect(dockerFailureHint('no matching manifest for linux/arm64')).not.toMatch(/--platform/)
        expect(dockerFailureHint('exec /opt/tabby/bin/tabby: exec format error')).toMatch(/qemu-user-static/)
        expect(dockerFailureHint('cuda: cannot open shared object file')).toMatch(/CUDA/)
        expect(dockerFailureHint('Cannot connect to the Docker daemon')).toMatch(/not running/)
        expect(dockerFailureHint('docker.sock connection refused')).toMatch(/not running/)
        expect(dockerFailureHint('permission denied /var/run/docker.sock')).toMatch(/usermod -aG docker/)
        expect(dockerFailureHint('Cannot connect to the Docker daemon')).toMatch(/systemctl start docker/)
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

describe('install commands use the picked models', () => {
    // The commands as they were written out before (fixed models), with the data in ~/.tlinkAI: the defaults must still give exactly these.
    const before = {
        dockerUnix: 'docker run -d --name tabby -p 8080:8080 -v "$HOME/.tlinkAI:/data" registry.tabbyml.com/tabbyml/tabby serve --model StarCoder-1B --chat-model Qwen2-1.5B-Instruct --device cpu --chat-device cpu',
        dockerUnixArmCompat: 'docker run -d --name tabby -p 8080:8080 -v "$HOME/.tlinkAI:/data" --platform linux/amd64 registry.tabbyml.com/tabbyml/tabby serve --model StarCoder-1B --chat-model Qwen2-1.5B-Instruct --device cpu --chat-device cpu',
        dockerWindows: 'docker run -d --name tabby -p 8080:8080 -v "%USERPROFILE%\\\\.tlinkAI:/data" registry.tabbyml.com/tabbyml/tabby serve --model StarCoder-1B --chat-model Qwen2-1.5B-Instruct --device cpu --chat-device cpu',
        dockerWindowsArmCompat: 'docker run -d --name tabby -p 8080:8080 -v "%USERPROFILE%\\\\.tlinkAI:/data" --platform linux/amd64 registry.tabbyml.com/tabbyml/tabby serve --model StarCoder-1B --chat-model Qwen2-1.5B-Instruct --device cpu --chat-device cpu',
        windowsNativeOld: `powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $zip=Join-Path $env:TEMP 'tabby_windows.zip'; $dest=Join-Path $env:LOCALAPPDATA 'Tlink\\\\Tabby'; Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/TabbyML/tabby/releases/latest/download/tabby_x86_64-windows-msvc-cpu.zip' -OutFile $zip; if(Test-Path $dest){Remove-Item $dest -Recurse -Force}; Expand-Archive -Path $zip -DestinationPath $dest -Force; $exe=Get-ChildItem -Path $dest -Filter tabby.exe -Recurse | Select-Object -First 1; if(-not $exe){throw 'tabby.exe not found in package'}; $env:TABBY_ROOT=Join-Path $env:USERPROFILE '.tlinkAI'; $config=Join-Path $env:TABBY_ROOT 'config.toml'; $args=if(Test-Path $config){'serve'}else{'serve --model StarCoder-1B --chat-model Qwen2-1.5B-Instruct'}; Start-Process -FilePath $exe.FullName -ArgumentList $args -WindowStyle Hidden; Write-Output ('Tabby started from ' + $exe.FullName)"`,
    }
    const defaults = { completionModel: DEFAULT_TABBY_COMPLETION_MODEL, chatModel: DEFAULT_TABBY_CHAT_MODEL }

    test('the default models give the same commands as before', () => {
        expect(tabbyDockerRunCommand({ platform: 'linux', arm64: false, ...defaults })).toBe(before.dockerUnix)
        expect(tabbyDockerRunCommand({ platform: 'linux', arm64: true, ...defaults })).toBe(before.dockerUnixArmCompat)
        expect(tabbyDockerRunCommand({ platform: 'win32', arm64: false, ...defaults })).toBe(before.dockerWindows)
        expect(tabbyDockerRunCommand({ platform: 'win32', arm64: true, ...defaults })).toBe(before.dockerWindowsArmCompat)
        // Windows install: the same steps, after stopping a running server
        // (its files can't be replaced while it runs), as a script block that
        // also pastes into PowerShell, serving on 127.0.0.1.
        const install = tabbyWindowsInstallCommand(defaults)
        expect(install).toBe(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${tabbyWindowsInstallScript(defaults)}"`)
        const steps = (command: string) => command
            .replace(/^.*?\$ErrorActionPreference='Stop'; /, '')
            .replace(/\$ProgressPreference='SilentlyContinue'; /, '')
            .replace(/Get-CimInstance .*?Start-Sleep -Milliseconds 750; /, '')
            .replace(/ \}"?$|"$/, '')
            .replace(/\$serveArgs/g, '$args')
            .replace(/ --host 127\.0\.0\.1/g, '')
            .replace(/\\+/g, '\\')
        expect(steps(install)).toBe(steps(before.windowsNativeOld))
        expect(install.indexOf(WINDOWS_STOP_TABBY_SERVER)).toBeLessThan(install.indexOf('Remove-Item $dest'))
        expect(install.indexOf(WINDOWS_STOP_TABBY_MODEL_SERVERS)).toBeLessThan(install.indexOf('Remove-Item $dest'))
        // A failed download leaves the running server alone.
        expect(install.indexOf('Invoke-WebRequest')).toBeLessThan(install.indexOf(WINDOWS_STOP_TABBY_SERVER))
        expect(install).not.toContain('$args=')
    })

    test('Install via NexTerm (Docker): only this computer reaches the server, and it starts again after a restart', () => {
        const local = tabbyDockerRunCommand({ platform: 'linux', arm64: false, local: true, ...defaults })
        expect(local).toBe(before.dockerUnix.replace('--name tabby -p 8080:8080', '--name tabby --restart unless-stopped -p 127.0.0.1:8080:8080'))
    })

    test('Install by hand on Windows: commands for PowerShell, not cmd.exe', () => {
        const script = tabbyWindowsInstallScript(defaults)
        expect(script.startsWith('& { ')).toBe(true)
        expect(script.endsWith(' }')).toBe(true)
        expect(script).not.toContain('powershell -')
        expect(script).toContain("$dest=Join-Path $env:LOCALAPPDATA 'Tlink\\Tabby'")
        const docker = tabbyDockerRunCommand({ platform: 'win32', arm64: false, powershell: true, ...defaults })
        expect(docker).toContain('-v "$env:USERPROFILE\\.tlinkAI:/data"')
        expect(docker).not.toContain('%USERPROFILE%')
    })

    test('the picked models go into the commands', () => {
        const picked = { completionModel: 'TabbyML/DeepseekCoder-1.3B', chatModel: 'Qwen2.5-Coder-7B-Instruct' }
        const docker = tabbyDockerRunCommand({ platform: 'linux', arm64: false, ...picked })
        expect(docker).toContain('serve --model TabbyML/DeepseekCoder-1.3B --chat-model Qwen2.5-Coder-7B-Instruct --device cpu')
        expect(tabbyWindowsInstallCommand(picked)).toContain("'serve --model TabbyML/DeepseekCoder-1.3B --chat-model Qwen2.5-Coder-7B-Instruct --host 127.0.0.1'")
    })

    test('a pick that is not a plain model id, or none, gets the default instead of reaching the shell', () => {
        const odd = { completionModel: 'x; rm -rf ~', chatModel: '' }
        const docker = tabbyDockerRunCommand({ platform: 'linux', arm64: false, ...odd })
        expect(docker).toContain(`--model ${DEFAULT_TABBY_COMPLETION_MODEL} --chat-model ${DEFAULT_TABBY_CHAT_MODEL}`)
        expect(docker).not.toContain('rm -rf')
        expect(tabbyWindowsInstallCommand(odd)).not.toContain('rm -rf')
    })
})

describe('Install by hand: commands for each system', () => {
    const picked = { completionModel: 'TabbyML/DeepseekCoder-1.3B', chatModel: 'Qwen2.5-Coder-7B-Instruct' }

    test('this computer\'s system picks which commands show first', () => {
        expect(tabbyInstallSystemFor('darwin')).toBe('mac')
        expect(tabbyInstallSystemFor('win32')).toBe('windows')
        expect(tabbyInstallSystemFor('linux')).toBe('linux')
        expect(tabbyInstallSystemFor('freebsd')).toBe('linux')
    })

    test('Linux download: the regular build, or the NVIDIA (CUDA) one, unpacked into ~/tabby', () => {
        const cpu = tabbyLinuxInstallCommand(false)
        expect(cpu).toBe('mkdir -p ~/tabby && curl -fL https://github.com/TabbyML/tabby/releases/latest/download/tabby_x86_64-manylinux_2_28.tar.gz | tar -xz -C ~/tabby --strip-components=1')
        const nvidia = tabbyLinuxInstallCommand(true)
        expect(nvidia).toContain('/tabby_x86_64-manylinux_2_28-cuda123.tar.gz |')
        expect(nvidia).toContain('tar -xz -C ~/tabby --strip-components=1')
    })

    test('Linux start: the picked models, in the background, on the graphics card when it has an NVIDIA one', () => {
        expect(tabbyLinuxStartCommand(picked, false)).toBe(
            'TABBY_ROOT=~/.tlinkAI nohup ~/tabby/tabby serve --model TabbyML/DeepseekCoder-1.3B --chat-model Qwen2.5-Coder-7B-Instruct > ~/tabby/server.log 2>&1 &')
        expect(tabbyLinuxStartCommand(picked, true)).toContain('--chat-model Qwen2.5-Coder-7B-Instruct --device cuda >')
    })

    test('another Mac: start with the picked models on the Mac\'s graphics', () => {
        expect(tabbyMacStartCommand(picked)).toBe(
            'TABBY_ROOT=~/.tlinkAI nohup tabby serve --model TabbyML/DeepseekCoder-1.3B --chat-model Qwen2.5-Coder-7B-Instruct --device metal > ~/Library/Logs/tabby-server.log 2>&1 &')
    })

    test('Docker with an NVIDIA graphics card passes the GPU in and runs on CUDA', () => {
        const docker = tabbyDockerRunCommand({ platform: 'linux', arm64: false, nvidia: true, ...picked })
        expect(docker).toContain('docker run -d --name tabby --gpus all -p 8080:8080')
        expect(docker).toContain('--device cuda --chat-device cuda')
        expect(docker).not.toContain('--device cpu')
        expect(tabbyDockerRunCommand({ platform: 'linux', arm64: false, nvidia: false, ...picked })).not.toContain('--gpus')
    })

    test('a pick that is not a plain model id gets the default in these commands too', () => {
        const odd = { completionModel: 'x; rm -rf ~', chatModel: '$(id)' }
        for (const command of [tabbyLinuxStartCommand(odd, false), tabbyLinuxStartCommand(odd, true), tabbyMacStartCommand(odd)]) {
            expect(command).toContain(`--model ${DEFAULT_TABBY_COMPLETION_MODEL} --chat-model ${DEFAULT_TABBY_CHAT_MODEL}`)
            expect(command).not.toContain('rm -rf')
            expect(command).not.toContain('$(id)')
        }
    })
})
