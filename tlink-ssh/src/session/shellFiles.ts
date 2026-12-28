// Files over plain shell commands, for a server without the SFTP service
// (Junos and Junos EVO unless `system services ssh sftp-server` is set).
// `scp -O` works on those, but can't list a folder or go on in the middle of a
// file; the shell it relies on can do both. ShellFiles stands in for the SSH
// library's SFTP object, so SFTPSession works the same on either.
import { NEVER, Observable, Subscription } from 'rxjs'
import * as russh from 'russh'

/** A command running on the server, without a terminal: bytes go through unchanged. */
export interface RemoteCommand {
    data$: Observable<Uint8Array>
    /** Emits when the server ended the output or closed the channel. */
    ended$: Observable<unknown>
    write: (data: Uint8Array) => Promise<void>
    eof: () => Promise<void>
    close: () => Promise<void>
    /** Starts it: subscribe to the output first. */
    start: (command: string) => Promise<void>
}

/** The parts of the SSH library's file handle that SFTPFileHandle uses. */
export interface RemoteFile {
    read: (max: number) => Promise<Uint8Array>
    writeAll: (data: Uint8Array) => Promise<void>
    shutdown: () => Promise<void>
    /** Only in NexTerm's build of the library. */
    seek?: (position: number) => Promise<number>
}

/** The parts of the SSH library's SFTP object that SFTPSession uses. */
export interface FileAccess extends Pick<russh.SFTP,
'closed$' | 'readDirectory' | 'readlink' | 'stat' | 'removeDirectory' | 'createDirectory' | 'rename' | 'removeFile' | 'chmod'> {
    open: (path: string, mode: number) => Promise<RemoteFile>
}

/** Bytes asked for with one command: the output can't be paused, so this is also the most kept in memory per file. */
export const SEGMENT = 8 * 1024 * 1024
/** dd reads whole blocks of this size. */
const BLOCK = 64 * 1024
/** Without output for this long, a command is given up. */
const SILENCE_MS = 60_000
/** The same for the first ones, on a device that may not have a shell at all. */
const FIRST_SILENCE_MS = 10_000
/** Output that's still on its way when the end is reported. */
const LATE_OUTPUT_MS = 500
/** How long a failed write waits to hear why the command ended. */
const REASON_MS = 2000
/** Channels used side by side: servers allow about 10 on a connection, terminals included. */
const MAX_TRANSFERS = 4
const MAX_COMMANDS = 2

const S_IFMT = 0o170000
const S_IFDIR = 0o040000
const S_IFLNK = 0o120000
const S_IFREG = 0o100000

/** How a login's shell or CLI is asked to run a POSIX sh script. */
export type Wrapper = (script: string) => string

/**
 * A script with nothing in it that sh, csh (root on Junos EVO) or the Junos
 * CLI would treat specially: every other byte is written in octal and turned
 * back by the sh that runs it. csh, for one, expands "!" inside single quotes.
 */
export function encodeScript (script: string): string {
    const safe = /[A-Za-z0-9/._,:=@+-]/
    const encoded = Array.from(new TextEncoder().encode(script), byte => {
        const char = String.fromCharCode(byte)
        return byte < 0x80 && safe.test(char) ? char : `\\\\0${byte.toString(8).padStart(3, '0')}`
    }).join('')
    return `sh -c 'set -f; IFS=; eval $(printf %b ${encoded})'`
}

const WRAPPERS: Wrapper[] = [
    encodeScript,
    // A login that lands in the Junos CLI
    script => `start shell command "${encodeScript(script)}"`,
    // fish turns \\ into \ inside single quotes too
    script => encodeScript(script).replace(/\\/g, '\\\\'),
]

/** A path as one word of a sh script. Never starts with "-", so it isn't taken for an option. */
export function shellPath (path: string): string {
    const plain = path.startsWith('/') ? path : `./${path}`
    return `'${plain.replace(/'/g, '\'\\\'\'')}'`
}

function lastLine (output: string): string {
    return output.split('\n').map(part => part.trim()).filter(Boolean).pop() ?? ''
}

/** A tool's complaint without the tool and the path: "mkdir: cannot create directory '/x': File exists" → "File exists". */
export function toolError (output: string): string {
    const line = lastLine(output)
    return /: ([^:]+)$/.exec(line)?.[1] ?? line
}

export interface ListedFile {
    name: string
    mode: number
    size: number
    mtime: number
}

/** The lines of a listing: "81a4 1024 1798416008 ./name". A name may have line breaks in it. */
export function parseListing (output: string): ListedFile[] {
    const files: ListedFile[] = []
    for (const line of output.replace(/\n$/, '').split('\n')) {
        const match = /^([0-9a-f]+) (\d+) (-?\d+) \.\/([^/]+)$/.exec(line)
        if (match) {
            files.push({ name: match[4], mode: parseInt(match[1], 16), size: Number(match[2]), mtime: Number(match[3]) })
        } else if (files.length) {
            files[files.length - 1].name += '\n' + line
        }
    }
    // A name with "/" in it was made up of a line break and something else
    return files.filter(file => !file.name.includes('/'))
}

/** At most `max` holders at once; the others wait their turn. */
class Slots {
    private waiting: (() => void)[] = []

    constructor (private free: number) { }

    async take (): Promise<() => void> {
        if (this.free > 0) {
            this.free--
        } else {
            await new Promise<void>(resolve => this.waiting.push(resolve))
        }
        let released = false
        return () => {
            if (released) {
                return
            }
            released = true
            const next = this.waiting.shift()
            if (next) {
                next()
            } else {
                this.free++
            }
        }
    }
}

/**
 * A command's output after its first mark. What comes before that (a .cshrc or
 * .bashrc that prints something) isn't part of it.
 */
class CommandOutput {
    /** Output not taken yet. */
    chunks: Uint8Array[] = []
    started = false
    /** The command is over, or nothing came for too long. */
    over = false
    failure: Error|null = null
    private head = new Uint8Array(0)
    private waiting: (() => void)[] = []
    private timer: ReturnType<typeof setTimeout>|null = null
    private subscriptions = new Subscription()

    /** silence: how long it may print nothing, 0 for no limit. */
    constructor (private command: RemoteCommand, private begin: string, private silence: number) {
        this.subscriptions.add(command.data$.subscribe(data => this.add(data)))
        this.subscriptions.add(command.ended$.subscribe(() => {
            setTimeout(() => this.end(), LATE_OUTPUT_MS)
        }))
        this.limitSilence(silence)
    }

    /** What came when the first mark never did: the reason the script didn't run. */
    get refusal (): Error {
        return new Error(lastLine(new TextDecoder().decode(this.head)) || 'the server didn\'t run the command')
    }

    /** More output, or the end. */
    async change (): Promise<void> {
        await new Promise<void>(resolve => this.waiting.push(resolve))
    }

    end (failure: Error|null = null): void {
        if (this.over) {
            return
        }
        this.over = true
        this.failure = failure
        this.limitSilence(0)
        this.subscriptions.unsubscribe()
        // Not waited for: on a dropped link that takes until a timeout
        this.command.close().catch(() => null)
        this.notify()
    }

    limitSilence (silence: number): void {
        this.silence = silence
        if (this.timer) {
            clearTimeout(this.timer)
        }
        this.timer = silence && !this.over ? setTimeout(() => this.end(new Error('timed out')), silence) : null
    }

    private notify (): void {
        this.waiting.splice(0).forEach(wake => wake())
    }

    private add (data: Uint8Array): void {
        this.limitSilence(this.silence)
        if (!this.started) {
            this.head = Buffer.concat([this.head, data])
            const at = Buffer.from(this.head.buffer, this.head.byteOffset, this.head.length).indexOf(this.begin)
            if (at < 0) {
                return
            }
            this.started = true
            data = this.head.subarray(at + this.begin.length)
        }
        if (data.length) {
            this.chunks.push(data)
        }
        this.notify()
    }
}

/** A script's own output and exit status, once it's over. */
interface CommandResult {
    output: string
    /** What went wrong, or null when it did what it should. */
    failure: Error|null
}

export class ShellFiles implements FileAccess {
    /** Ends with the connection, which the SFTPSession is told on its own. */
    readonly closed$ = NEVER
    private transfers = new Slots(MAX_TRANSFERS)
    private commands = new Slots(MAX_COMMANDS)
    /** Not guessable, so a file name can't end a listing early. */
    private mark = `nexterm-${Math.random().toString(36).slice(2, 10)}`
    private wrap: Wrapper = encodeScript
    private bsd = false

    private constructor (private newCommand: () => Promise<RemoteCommand>) { }

    /** Finds out how to run scripts on the server. Throws when it has no shell for this login, or not the tools. */
    static async open (newCommand: () => Promise<RemoteCommand>): Promise<ShellFiles> {
        const files = new ShellFiles(newCommand)
        const reasons = new Set<string>()
        for (const wrap of WRAPPERS) {
            files.wrap = wrap
            let output = ''
            try {
                output = await files.run([
                    'if stat -c %s / >/dev/null 2>&1; then echo gnu; elif stat -f %z / >/dev/null 2>&1; then echo bsd; else echo missing stat; fi',
                    'for t in find dd cat mv rm mkdir rmdir chmod readlink; do command -v $t >/dev/null 2>&1 || echo missing $t; done',
                ].join('\n'), FIRST_SILENCE_MS)
            } catch (error) {
                reasons.add(error.message)
                continue
            }
            const missing = output.split('\n').filter(line => line.startsWith('missing ')).map(line => line.slice(8))
            if (missing.length) {
                throw new Error(`no ${missing.join(', ')} command there`)
            }
            files.bsd = output.startsWith('bsd')
            return files
        }
        throw new Error([...reasons].join('; '))
    }

    async readDirectory (path: string): Promise<russh.SFTPDirectoryEntry[]> {
        const format = this.bsd ? '-f \'%Xp %z %m %N\'' : '-c \'%f %s %Y %n\''
        const output = await this.run([
            `cd ${shellPath(path)} || exit 1`,
            '[ -r . ] || { echo ": Permission denied"; exit 1; }',
            // A file that's gone again by the time of its stat is just not listed
            `find . -maxdepth 1 ! -name . -exec stat ${format} {} + 2>/dev/null`,
            'exit 0',
        ].join('\n'))
        return parseListing(output).map(({ name, ...file }) => ({ name, metadata: this.metadata(file) }))
    }

    async readlink (path: string): Promise<string> {
        return (await this.run(`readlink ${shellPath(path)} || { echo ": Not a link"; exit 1; }`)).replace(/\n$/, '')
    }

    async stat (path: string): Promise<russh.SFTPMetadata> {
        const format = this.bsd ? '-f \'%Xp %z %m\'' : '-c \'%f %s %Y\''
        const output = await this.run(`stat -L ${format} ${shellPath(path)}`)
        const [mode, size, mtime] = output.trim().split(' ')
        return this.metadata({ mode: parseInt(mode, 16), size: Number(size), mtime: Number(mtime) })
    }

    async removeDirectory (path: string): Promise<void> {
        await this.run(`rmdir ${shellPath(path)}`)
    }

    async createDirectory (path: string): Promise<void> {
        await this.run(`mkdir ${shellPath(path)}`)
    }

    async removeFile (path: string): Promise<void> {
        const file = shellPath(path)
        await this.run(`[ -e ${file} ] || [ -L ${file} ] || { echo ": No such file or directory"; exit 1; }\nrm -f ${file}`)
    }

    /** As over SFTP, a file already there isn't replaced (and mv would move into a folder there). */
    async rename (oldPath: string, newPath: string): Promise<void> {
        const target = shellPath(newPath)
        await this.run(`if [ -e ${target} ] || [ -L ${target} ]; then echo ": File exists"; exit 1; fi\nmv -f ${shellPath(oldPath)} ${target}`)
    }

    async chmod (path: string, mode: string|number): Promise<void> {
        const bits = typeof mode === 'string' ? parseInt(mode, 8) : mode
        await this.run(`chmod ${(bits & 0o7777).toString(8)} ${shellPath(path)}`)
    }

    async open (path: string, mode: number): Promise<RemoteFile> {
        const file = shellPath(path)
        if (mode & russh.OPEN_WRITE) {
            if (mode & russh.OPEN_TRUNCATE) {
                await this.run(`: > ${file}`)
            } else if (mode & russh.OPEN_APPEND) {
                await this.run(`[ -f ${file} ] || { echo ": No such file"; exit 1; }\n[ -w ${file} ] || { echo ": Permission denied"; exit 1; }`)
            } else {
                throw new Error('files can only be replaced or added to here')
            }
            return new ShellFileWriter(await this.startTransfer(), this.reporting(`cat >> ${file}`), this.result)
        }
        const { size, type } = await this.stat(path)
        if (type === russh.SFTPFileType.Directory) {
            throw new Error('Is a directory')
        }
        await this.run(`[ -r ${file} ] || { echo ": Permission denied"; exit 1; }`)
        return new ShellFileReader(this.startTransfer, file, size)
    }

    private metadata ({ mode, size, mtime }: Omit<ListedFile, 'name'>): russh.SFTPMetadata {
        const kind = mode & S_IFMT
        let type = russh.SFTPFileType.Other
        if (kind === S_IFDIR) {
            type = russh.SFTPFileType.Directory
        } else if (kind === S_IFLNK) {
            type = russh.SFTPFileType.Symlink
        } else if (kind === S_IFREG) {
            type = russh.SFTPFileType.File
        }
        return { size, mtime, permissions: mode, type }
    }

    /** Runs a script and returns what it printed; throws with its complaint when it fails. */
    private async run (script: string, silence = SILENCE_MS): Promise<string> {
        const release = await this.commands.take()
        try {
            const output = await this.launch(await this.newCommand(), this.reporting(script), silence)
            const { output: text, failure } = await this.result(output)
            if (failure) {
                throw failure
            }
            return text
        } finally {
            release()
        }
    }

    /** The script, followed by its exit status on a line of its own (the SSH library doesn't pass on the real one). */
    private reporting (script: string): string {
        return `( ${script}\n) 2>&1\necho "${this.mark}-end $?"`
    }

    private result = async (output: CommandOutput): Promise<CommandResult> => {
        const end = new RegExp(`${this.mark}-end (\\d+)\\n`)
        const decoder = new TextDecoder()
        let text = ''
        while (true) {
            // (read before the output is taken: what comes together with the end counts)
            const { over } = output
            for (const chunk of output.chunks.splice(0)) {
                text += decoder.decode(chunk, { stream: true })
            }
            // Only at the end of what's there, not in all of a long listing each time
            const tail = Math.max(0, text.length - 1000)
            const match = end.exec(text.slice(tail))
            if (match) {
                output.end()
                text = text.slice(0, tail + match.index)
                const failed = match[1] !== '0'
                return { output: text, failure: failed ? new Error(toolError(text) || `failed with status ${match[1]}`) : null }
            }
            if (over) {
                return { output: text, failure: output.failure ?? (output.started ? new Error('the server ended the command early') : output.refusal) }
            }
            await output.change()
        }
    }

    /** Starts a script; its output follows the first mark. */
    private launch = async (command: RemoteCommand, script: string, silence: number): Promise<CommandOutput> => {
        const output = new CommandOutput(command, `${this.mark}-begin\n`, silence)
        try {
            await command.start(this.wrap(`unset IFS; set +f\necho ${this.mark}-begin\n${script}`))
        } catch (error) {
            output.end(error)
        }
        return output
    }

    /** A channel for a file's content, once one is free. */
    private startTransfer = async (): Promise<Transfer> => {
        const release = await this.transfers.take()
        try {
            const command = await this.newCommand()
            return { command, release, launch: (script, silence) => this.launch(command, script, silence) }
        } catch (error) {
            release()
            throw error
        }
    }
}

interface Transfer {
    command: RemoteCommand
    release: () => void
    launch: (script: string, silence: number) => Promise<CommandOutput>
}

/** Reads a file from any byte on, one command per SEGMENT. */
class ShellFileReader implements RemoteFile {
    private position = 0
    private segment: { transfer: Transfer, output: CommandOutput, skip: number, length: number, taken: number }|null = null
    private closed = false

    /** size 0 is also what files under /proc report, so there the output's end counts. */
    constructor (private startTransfer: () => Promise<Transfer>, private file: string, private size: number) { }

    async seek (position: number): Promise<number> {
        this.endSegment()
        this.position = position
        return position
    }

    async read (max: number): Promise<Uint8Array> {
        while (!this.closed) {
            const segment = this.segment ?? await this.nextSegment()
            if (!segment) {
                break
            }
            const { output, length } = segment
            const chunk = output.chunks.shift()
            if (chunk && segment.skip) {
                // From the start of the block to the byte asked for
                const skipped = Math.min(segment.skip, chunk.length)
                segment.skip -= skipped
                if (skipped < chunk.length) {
                    output.chunks.unshift(chunk.subarray(skipped))
                }
                continue
            }
            if (chunk) {
                // Nothing past the bytes asked for: a CLI may add a line of its own
                const wanted = Math.min(max, chunk.length, length - segment.taken)
                if (wanted < chunk.length) {
                    output.chunks.unshift(chunk.subarray(wanted))
                }
                segment.taken += wanted
                this.position += wanted
                if (segment.taken >= length) {
                    this.endSegment()
                }
                return chunk.subarray(0, wanted)
            }
            if (output.over) {
                const { taken } = segment
                this.endSegment()
                if (output.failure) {
                    throw output.failure
                }
                if (!output.started) {
                    throw output.refusal
                }
                if (!taken) {
                    // The end of the file
                    break
                }
                continue
            }
            await output.change()
        }
        return new Uint8Array(0)
    }

    async writeAll (): Promise<void> {
        throw new Error('this file is open for reading')
    }

    async shutdown (): Promise<void> {
        this.closed = true
        this.endSegment()
    }

    private async nextSegment (): Promise<typeof this.segment> {
        if (this.size > 0 && this.position >= this.size) {
            return null
        }
        const transfer = await this.startTransfer()
        const length = this.size > 0 ? Math.min(SEGMENT, this.size - this.position) : SEGMENT
        const skip = this.position % BLOCK
        const blocks = `skip=${(this.position - skip) / BLOCK} count=${Math.ceil((skip + length) / BLOCK)}`
        const output = await transfer.launch(`dd if=${this.file} bs=${BLOCK} ${blocks} 2>/dev/null`, SILENCE_MS)
        this.segment = { transfer, output, skip, length, taken: 0 }
        if (this.closed) {
            this.endSegment()
        }
        return this.segment
    }

    private endSegment (): void {
        this.segment?.output.end()
        this.segment?.transfer.release()
        this.segment = null
    }
}

/** Adds to a file through one `cat` that runs until the handle is closed. */
class ShellFileWriter implements RemoteFile {
    private output: Promise<CommandOutput>
    private result: Promise<CommandResult>
    /** Rejects when cat ends before it was told to (a full disk): a write would wait for it forever. */
    private endedEarly: Promise<never>

    constructor (private transfer: Transfer, script: string, resultOf: (output: CommandOutput) => Promise<CommandResult>) {
        // It prints nothing until it's done, however long the upload takes
        this.output = transfer.launch(script, 0)
        this.result = this.output.then(resultOf)
        this.endedEarly = this.result.then(({ failure }) => {
            throw failure ?? new Error('the server ended the command early')
        })
        this.endedEarly.catch(() => null)
    }

    async read (): Promise<Uint8Array> {
        throw new Error('this file is open for writing')
    }

    async writeAll (data: Uint8Array): Promise<void> {
        try {
            await Promise.race([this.transfer.command.write(data), this.endedEarly])
        } catch (error) {
            // A closed channel fails the write before cat's own reason (a full
            // disk) or the end of the connection is known
            let timer: ReturnType<typeof setTimeout>|null = null
            const silence = new Promise(resolve => { timer = setTimeout(resolve, REASON_MS) })
            await Promise.race([this.endedEarly, silence]).finally(() => {
                if (timer) {
                    clearTimeout(timer)
                }
            })
            throw error
        }
    }

    async shutdown (): Promise<void> {
        const output = await this.output
        output.limitSilence(SILENCE_MS)
        try {
            this.transfer.command.eof().catch(() => null)
            const { failure } = await this.result
            if (failure) {
                throw failure
            }
        } finally {
            this.transfer.release()
        }
    }
}
