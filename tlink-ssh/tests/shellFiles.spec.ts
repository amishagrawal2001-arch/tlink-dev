// ShellFiles against real shells: every login shell found on this computer (csh
// is root's on Junos EVO), and a stand-in for a login that lands in the Junos CLI.
// On macOS this runs the BSD tools, on Linux (CI) the GNU ones.
import { spawn, spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Subject, delay, filter } from 'rxjs'

jest.mock('russh', () => ({
    OPEN_READ: 1, OPEN_WRITE: 2, OPEN_APPEND: 4, OPEN_CREATE: 8, OPEN_TRUNCATE: 16,
    SFTPFileType: { Directory: 0, File: 1, Symlink: 2, Other: 3 },
}), { virtual: true })

// eslint-disable-next-line import/first
import { encodeScript, parseListing, RemoteCommand, SEGMENT, ShellFiles, shellPath, toolError } from '../src/session/shellFiles'

const READ = 1, WRITE = 2, APPEND = 4, CREATE = 8, TRUNCATE = 16

const has = (program: string) => spawnSync('sh', ['-c', `command -v ${program}`]).status === 0

/** Like a server: the command goes to the login's shell, its errors apart from the output. */
function server (login: string[], log: string[] = []): () => Promise<RemoteCommand> {
    return async () => {
        const data$ = new Subject<Uint8Array>()
        const ended$ = new Subject<void>()
        let child: ReturnType<typeof spawn>|null = null
        return {
            data$, ended$,
            async start (command) {
                log.push(command)
                child = spawn(login[0], [...login.slice(1), command], { stdio: ['pipe', 'pipe', 'ignore'] })
                child.stdin!.on('error', () => null)
                child.stdout!.on('data', data => data$.next(new Uint8Array(data)))
                child.stdout!.on('end', () => ended$.next())
            },
            async write (data) {
                // Fails like the real one: a write that "worked" after the end would never let the end be seen
                await new Promise<void>((resolve, reject) => {
                    child!.stdin!.write(data, error => error ? reject(new Error('Failed to send data to channel')) : resolve())
                })
            },
            async eof () { child!.stdin!.end() },
            async close () {
                child?.stdin!.destroy()
                child?.stdout!.destroy()
            },
        }
    }
}

describe('encodeScript', () => {
    it('leaves nothing a shell or a CLI reads its own way', () => {
        const command = encodeScript('echo "a!b" \'$x\' `y` *?~ | # é\n')
        expect(command).toMatch(/^sh -c 'set -f; IFS=; eval \$\(printf %b [A-Za-z0-9/._,:=@+\\-]+\)'$/)
    })
})

describe('shellPath', () => {
    it('quotes, and keeps a name from being an option', () => {
        expect(shellPath('/a b/it\'s')).toBe('\'/a b/it\'\\\'\'s\'')
        expect(shellPath('-rf')).toBe('\'./-rf\'')
    })
})

describe('toolError', () => {
    it.each([
        ['mkdir: cannot create directory \'/x\': File exists\n', 'File exists'],
        ['sh: line 1: /x: Permission denied', 'Permission denied'],
        ['\n% Invalid input\n', '% Invalid input'],
        ['', ''],
    ])('%j', (output, expected) => {
        expect(toolError(output)).toBe(expected)
    })
})

describe('parseListing', () => {
    it('reads names with spaces and line breaks', () => {
        expect(parseListing('81a4 12 1798416008 ./a b\n41ed 4096 5 ./two\nlines\na1ff 3 -1 ./l\n')).toEqual([
            { name: 'a b', mode: 0o100644, size: 12, mtime: 1798416008 },
            { name: 'two\nlines', mode: 0o40755, size: 4096, mtime: 5 },
            { name: 'l', mode: 0o120777, size: 3, mtime: -1 },
        ])
    })

    it('never lists a name with a path in it', () => {
        expect(parseListing('81a4 1 1 ./x\n81a4 1 1 ./../../etc/passwd\n')).toEqual([])
    })

    it('reads an empty folder', () => {
        expect(parseListing('')).toEqual([])
    })
})

const junosCli = path.join(os.tmpdir(), `nexterm-fake-cli-${process.pid}`)
const LOGINS: [string, string[]][] = [
    ...['sh', 'bash', 'dash', 'zsh', 'csh', 'tcsh', 'fish'].filter(has).map((shell): [string, string[]] => [shell, [shell, '-c']]),
    ['the Junos CLI', ['sh', junosCli]],
]

// Only knows "start shell command", and adds an empty line after the output
fs.writeFileSync(junosCli, `case "$1" in
"start shell command \\""*) c="\${1#start shell command \\"}"; sh -c "\${c%\\"}"; echo;;
*) echo; echo "error: unknown command.";;
esac
`)
afterAll(() => fs.rmSync(junosCli))

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

describeOnPosix('ShellFiles', () => {
    let dir = ''

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexterm-shellfiles-'))
    })

    afterEach(() => fs.rmSync(dir, { recursive: true }))

    const readAll = async (files: ShellFiles, file: string, from = 0, max = 256 * 1024) => {
        const handle = await files.open(file, READ)
        await handle.seek!(from)
        const chunks: Uint8Array[] = []
        while (true) {
            const chunk = await handle.read(max)
            if (!chunk.length) {
                break
            }
            expect(chunk.length).toBeLessThanOrEqual(max)
            chunks.push(chunk)
        }
        await handle.shutdown()
        return Buffer.concat(chunks)
    }

    // Side by side: they wait for processes most of the time
    it.concurrent.each(LOGINS)('through %s: lists, reads, writes and changes files with odd names', async (_, login) => {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nexterm-shellfiles-'))
        try {
            const files = await ShellFiles.open(server(login))
            const folder = path.join(parent, 'it\'s a "test"! $HOME `x` *?~ \\n é')
            await files.createDirectory(folder)
            expect(await files.readDirectory(folder)).toEqual([])
            const bytes = Buffer.from(Array.from({ length: 300_000 }, (__, i) => (i * 7 + (i >> 8)) & 255))
            const names = ['plain', '-rf', 'a b', '!!', '%d%s', 'line\nbreak', '.hidden', 'ünï']
            for (const name of names) {
                const handle = await files.open(path.join(folder, name), WRITE | CREATE | TRUNCATE)
                await handle.writeAll(bytes.subarray(0, 100_000))
                await handle.writeAll(bytes.subarray(100_000))
                await handle.shutdown()
                expect(fs.readFileSync(path.join(folder, name)).equals(bytes)).toBe(true)
            }
            fs.symlinkSync('plain', path.join(folder, 'link'))
            fs.mkdirSync(path.join(folder, 'sub'))
            const listed = await files.readDirectory(folder)
            expect(listed.map(entry => entry.name).sort()).toEqual([...names, 'link', 'sub'].sort())
            const byName = new Map(listed.map(entry => [entry.name, entry.metadata]))
            expect(byName.get('plain')).toMatchObject({ type: 1, size: bytes.length })
            expect(byName.get('sub')!.type).toBe(0)
            expect(byName.get('link')!.type).toBe(2)
            expect(await files.readlink(path.join(folder, 'link'))).toBe('plain')
            await expect(files.readlink(path.join(folder, 'plain'))).rejects.toThrow('Not a link')

            expect((await readAll(files, path.join(folder, 'a b'))).equals(bytes)).toBe(true)
            expect((await readAll(files, path.join(folder, 'link'), 299_990, 4)).equals(bytes.subarray(299_990))).toBe(true)

            await files.chmod(path.join(folder, 'plain'), 0o600)
            const stat = await files.stat(path.join(folder, 'link'))
            expect(stat).toMatchObject({ type: 1, size: bytes.length, permissions: 0o100600 })
            expect(stat.mtime).toBe(Math.floor(fs.statSync(path.join(folder, 'plain')).mtimeMs / 1000))

            await expect(files.rename(path.join(folder, 'plain'), path.join(folder, 'sub'))).rejects.toThrow('File exists')
            await files.rename(path.join(folder, 'plain'), path.join(folder, 'new name'))
            await files.removeFile(path.join(folder, 'link'))
            await files.removeFile(path.join(folder, '-rf'))
            await files.removeDirectory(path.join(folder, 'sub'))
            expect(fs.readdirSync(folder).sort()).toEqual(['!!', '%d%s', '.hidden', 'a b', 'line\nbreak', 'new name', 'ünï'].sort())
        } finally {
            fs.rmSync(parent, { recursive: true })
        }
    }, 60_000)

    it('adds to a partial file, and says when it can\'t', async () => {
        const files = await ShellFiles.open(server(['sh', '-c']))
        const file = path.join(dir, 'part')
        fs.writeFileSync(file, 'abc')
        const handle = await files.open(file, WRITE | APPEND)
        await handle.writeAll(Buffer.from('def'))
        await handle.shutdown()
        expect(fs.readFileSync(file, 'utf8')).toBe('abcdef')
        await expect(files.open(path.join(dir, 'none'), WRITE | APPEND)).rejects.toThrow('No such file')
        await expect(files.open(path.join(dir, 'no', 'x'), WRITE | CREATE | TRUNCATE)).rejects.toThrow(/No such file|nonexistent/i)
    })

    it('says what the server said', async () => {
        const files = await ShellFiles.open(server(['sh', '-c']))
        await expect(files.stat(path.join(dir, 'none'))).rejects.toThrow('No such file or directory')
        await expect(files.readDirectory(path.join(dir, 'none'))).rejects.toThrow(/No such file|can't cd/)
        await expect(files.removeFile(path.join(dir, 'none'))).rejects.toThrow('No such file or directory')
        await expect(files.createDirectory(dir)).rejects.toThrow('File exists')
        await expect(files.open(dir, READ)).rejects.toThrow('Is a directory')
    })

    it('reads a file larger than one segment, and an empty one', async () => {
        const files = await ShellFiles.open(server(['sh', '-c']))
        const bytes = Buffer.alloc(SEGMENT + 1_000_001, 'nexterm ')
        fs.writeFileSync(path.join(dir, 'big'), bytes)
        fs.writeFileSync(path.join(dir, 'empty'), '')
        expect((await readAll(files, path.join(dir, 'big'))).equals(bytes)).toBe(true)
        expect((await readAll(files, path.join(dir, 'empty'))).length).toBe(0)
    }, 30_000)

    it('ignores what a startup file prints', async () => {
        const noisy = path.join(dir, 'noisy')
        fs.writeFileSync(noisy, 'echo "Welcome!"; echo gnu; sh -c "$1"\n')
        const files = await ShellFiles.open(server(['sh', noisy]))
        fs.writeFileSync(path.join(dir, 'x'), 'content')
        expect((await readAll(files, path.join(dir, 'x'))).toString()).toBe('content')
        expect((await files.readDirectory(dir)).map(entry => entry.name).sort()).toEqual(['noisy', 'x'])
    })

    it('a write fails when the server can\'t store any more', async () => {
        const small = path.join(dir, 'small')
        fs.writeFileSync(small, 'trap "" XFSZ; ulimit -f 100; sh -c "$1"\n')
        const files = await ShellFiles.open(server(['sh', small]))
        const handle = await files.open(path.join(dir, 'x'), WRITE | CREATE | TRUNCATE)
        await expect((async () => {
            while (true) {
                await handle.writeAll(Buffer.alloc(64 * 1024))
            }
        })()).rejects.toThrow('File too large')
        await expect(handle.shutdown()).rejects.toThrow('File too large')
        // Its channel is free again, and the next file isn't affected
        await (await files.open(path.join(dir, 'y'), WRITE | CREATE | TRUNCATE)).shutdown()
    })

    it('a write into a closed channel fails with the reason the command ended, if there is one', async () => {
        const small = path.join(dir, 'small')
        fs.writeFileSync(small, 'trap "" XFSZ; ulimit -f 100; sh -c "$1"\n')
        const plain = server(['sh', small])
        const fill = async (heard: boolean): Promise<void> => {
            let uploading = false
            const files = await ShellFiles.open(async () => {
                const command = await plain()
                const listening = filter(() => heard || !uploading)
                let over = false
                command.ended$.subscribe(() => { over = true })
                return { ...command, data$: command.data$.pipe(listening, delay(200)), ended$: command.ended$.pipe(listening, delay(200)), write: async data => {
                    if (over) {
                        throw new Error('Failed to send data to channel')
                    }
                    await command.write(data)
                } }
            })
            const handle = await files.open(path.join(dir, `x${heard}`), WRITE | CREATE | TRUNCATE)
            uploading = true
            while (true) {
                await handle.writeAll(Buffer.alloc(64 * 1024))
            }
        }
        await expect(fill(true)).rejects.toThrow('File too large')
        await expect(fill(false)).rejects.toThrow('Failed to send data to channel')
    }, 15_000)

    it('gives up on a device without a shell, with its answer', async () => {
        const cli = path.join(dir, 'cli')
        fs.writeFileSync(cli, 'case "$1" in start*) echo "error: permission denied: shell";; *) echo; echo "error: unknown command: sh";; esac\n')
        await expect(ShellFiles.open(server(['sh', cli]))).rejects.toThrow(/^error: unknown command: sh; error: permission denied: shell$/)
    })

    it('runs four transfers and two commands at a time, and no more', async () => {
        let open = 0
        let most = 0
        const plain = server(['sh', '-c'])
        const files = await ShellFiles.open(async () => {
            const command = await plain()
            most = Math.max(most, ++open)
            let counted = true
            return { ...command, close: async () => {
                open -= counted ? 1 : 0
                counted = false
                await command.close()
            } }
        })
        fs.writeFileSync(path.join(dir, 'x'), 'content')
        const results = await Promise.all([
            ...Array.from({ length: 10 }, () => readAll(files, path.join(dir, 'x')).then(String)),
            ...Array.from({ length: 10 }, () => files.stat(path.join(dir, 'x')).then(({ size }) => size)),
        ])
        expect(results).toEqual([...Array(10).fill('content'), ...Array(10).fill(7)])
        expect(most).toBeLessThanOrEqual(6)
        expect(open).toBe(0)
    }, 30_000)
})
