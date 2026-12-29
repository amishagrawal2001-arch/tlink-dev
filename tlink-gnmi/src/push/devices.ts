import { DeviceSetup, SetupStep } from '../deviceSetup'
import { GnmiProfileOptions } from '../api'
import { Cli, CliRunner, PromptLooks, Quiet } from './cliRunner'

type Vendor = NonNullable<GnmiProfileOptions['vendor']> // eslint-disable-line @typescript-eslint/no-type-alias

/**
 * Puts a configuration on one kind of device: first what would change, then on
 * trial, then kept or undone. Every step throws with what the device said when
 * it isn't what was expected, so nothing goes on after an unknown answer.
 */
export interface PushDevice {
    /** After this the device undoes a trial by itself. Null: it can't, NexTerm has to. */
    trialMinutes: number | null
    /** Undoing is up to the device's own timer. */
    undoesOnlyByItself?: boolean
    /** What keeping it does besides, for the user to know. */
    keepNote?: string
    /** Logged in: gets the command line ready. */
    open: () => Promise<void>
    /** Enters the configuration without using it. The difference, or '' when there is none. */
    preview: () => Promise<string>
    /** Drops what `preview` entered. */
    cancel: () => Promise<void>
    /** Uses it, on trial. */
    apply: () => Promise<void>
    keep: () => Promise<void>
    undo: () => Promise<void>
}

/** Lines to enter: not the ones that use or leave the configuration, which have their own step. */
export function configurationLines (step: SetupStep): string[] {
    return step.commands.split('\n').map(line => line.trim()).filter(line => line && !/^(top|commit\b.*)$/.test(line))
}

const LONG = 90000
const name = (length = 6) => `nexterm-${Math.random().toString(36).slice(2, 2 + length)}`
const says = (output: string) => output.trim() ? `\n${output.trim()}` : ''

/** The device said no, and waits for the next command. */
export class Refused extends Error {
    constructor (command: string, output: string) {
        super(`The device refused "${command}":${says(output)}`)
    }
}

/** For commands that must not end in one of the device's errors. */
function strictly (cli: CliRunner, isProblem: RegExp) {
    return async (command: string, timeoutMs?: number): Promise<string> => {
        const output = await cli.run(command, timeoutMs)
        if (isProblem.test(output)) { throw new Refused(command, output) }
        return output
    }
}

const stepsThat = (setup: DeviceSetup, does: SetupStep['does']) => setup.steps.filter(s => s.does === does)

// ─── Junos ──────────────────────────────────────────────────────────

const JUNOS_PROMPT = /^[\w.-]+@[\w.-]+[>#] ?$/
const JUNOS_CONTEXT = /^(\[edit[^\]]*\]|\{[\w-]+(:[\w-]+)*\}(\[edit[^\]]*\])?)$/
const JUNOS_PROBLEM = /^\s*(error:|syntax error|unknown command|missing argument|invalid |permission denied|.* is ambiguous)/im

function junos (cli: CliRunner, setup: DeviceSetup): PushDevice {
    const certificate = stepsThat(setup, 'certificate').flatMap(configurationLines)
    const run = strictly(cli, JUNOS_PROBLEM)
    const commit = async (command: string) => {
        const output = await cli.run(`${command} comment "NexTerm: telemetry"`, LONG)
        if (JUNOS_PROBLEM.test(output) || !output.includes('commit complete')) { throw new Refused(command, output) }
        return output
    }
    const check = async () => {
        const output = await cli.run('commit check', LONG)
        if (!output.includes('configuration check succeeds')) { throw new Refused('commit check', output) }
    }
    let hasCertificate = false
    return {
        trialMinutes: 5,
        open: async () => {
            await cli.start()
            // Root lands in a shell.
            if (!JUNOS_PROMPT.test(cli.prompt)) { await cli.run('cli') }
            if (cli.prompt.endsWith('#')) { throw new Error('The device is in configuration mode right after the login.') }
            for (const setting of ['screen-length 0', 'screen-width 0', 'complete-on-space off']) { await cli.run(`set cli ${setting}`) }
            // Exclusive: Junos has no trial for a private one, and nobody else's commit keeps ours by accident.
            const output = await cli.run('configure exclusive')
            if (!cli.prompt.endsWith('#')) { throw new Error(`The configuration can't be changed now. Someone else has it open, has changes that aren't committed, or this user may not change it:${says(output)}`) }
        },
        preview: async () => {
            for (const line of stepsThat(setup, 'configuration').flatMap(configurationLines)) { await run(line) }
            await run('top')
            const difference = await run('show | compare')
            if (difference && certificate.length) {
                hasCertificate = (await cli.run('run show security pki local-certificate certificate-id nexterm')).includes('Certificate identifier: nexterm')
            } else if (difference) {
                await check()
            }
            return difference
        },
        cancel: async () => {
            await cli.run('rollback 0')
            await cli.run('exit')
        },
        apply: async () => {
            for (const line of hasCertificate ? [] : certificate) {
                const output = await cli.run(`run ${line}`, LONG)
                if (JUNOS_PROBLEM.test(output) && !/already exists/i.test(output)) { throw new Refused(line, output) }
            }
            await check()
            await commit('commit confirmed 5')
        },
        keep: async () => {
            await commit('commit')
            await cli.run('exit')
        },
        undo: async () => {
            await run('rollback 1')
            await commit('commit')
            await cli.run('exit')
        },
    }
}

// ─── Arista EOS, Cisco NX-OS and IOS XR ─────────────────────────────

const CLI_PROMPT = /^(RP\/\d+\/\w+\/CPU\d+:)?[\w.-]+(\([\w./:-]+\))?[>#] ?$/
/** `%` starts an error, but also syslog (`%SYS-5-CONFIG_I:`) and IOS XR's good news. */
const CLI_PROBLEM = /^\s*(%(?![A-Z0-9_]+-\d+-)(?!\s*confirming commit)|error\b|invalid (input|command)|permission denied|authorization (failed|denied))/im

async function openCli (cli: CliRunner): Promise<void> {
    await cli.start()
    if (cli.prompt.endsWith('>')) {
        await cli.run('enable')
        if (cli.prompt.endsWith('>')) { throw new Error('This user may not change the configuration ("enable" was refused).') }
    }
    await cli.run('terminal length 0')
    await cli.run('terminal width 511')
}

function eos (cli: CliRunner, setup: DeviceSetup): PushDevice {
    const session = name()
    const certificate = stepsThat(setup, 'certificate').flatMap(configurationLines)
    const run = strictly(cli, CLI_PROBLEM)
    return {
        trialMinutes: 5,
        keepNote: 'Keeping it also saves the running configuration ("write memory").',
        open: async () => openCli(cli),
        preview: async () => {
            await run(`configure session ${session}`)
            for (const line of stepsThat(setup, 'configuration').flatMap(configurationLines)) { await run(line) }
            // From wherever the lines ended back to the top of the session, which stays.
            await run('end')
            await run(`configure session ${session}`)
            const difference = await run('show session-config diffs')
            await run('end')
            return difference.split('\n').filter(line => !/^(---|\+\+\+|@@) /.test(line)).join('\n').trim()
        },
        cancel: async () => { await run(`configure session ${session} abort`) },
        apply: async () => {
            if (certificate.length && !(await cli.run('dir certificate:')).includes('nexterm.crt')) {
                for (const line of certificate) { await run(line, LONG) }
            }
            await run(`configure session ${session}`)
            await run('commit timer 00:05:00', LONG)
            if (cli.prompt.includes('(')) { await cli.run('end') }
        },
        keep: async () => {
            await run(`configure session ${session} commit`, LONG)
            await run('write memory', LONG)
        },
        undo: async () => { await run(`configure session ${session} abort`, LONG) },
    }
}

function iosxr (cli: CliRunner, setup: DeviceSetup): PushDevice {
    const run = strictly(cli, CLI_PROBLEM)
    let lines: string[] = []
    return {
        trialMinutes: 5,
        undoesOnlyByItself: true,
        open: async () => {
            await openCli(cli)
            const release = /version\s*:?\s*(\d+)\.(\d+)/i.exec(await cli.run('show version | include Version'))
            if (!release) { throw new Error('The release of this router couldn\'t be read, and the configuration depends on it.') }
            const isFrom = (from: [number, number]) => +release[1] > from[0] || +release[1] === from[0] && +release[2] >= from[1]
            const known = stepsThat(setup, 'configuration').sort((a, b) => (b.from?.[0] ?? 0) - (a.from?.[0] ?? 0))
            const step = known.find(s => !s.from || isFrom(s.from))
            if (!step || !setup.steps.some(s => s.from) && isFrom([26, 4])) { throw new Error('From IOS XR 26.4.1 on, only the encrypted form is possible.') }
            lines = configurationLines(step)
            await run('configure exclusive')
        },
        preview: async () => {
            for (const line of lines) { await run(line) }
            await run('root')
            const difference = await run('show commit changes diff')
            return /^\s*[-+#]/m.test(difference) ? difference.split('\n').filter(line => !/^(Building configuration|!! |end$|\w{3} \w{3} +\d+ \d+:\d+:\d+)/.test(line.trim())).join('\n') : ''
        },
        cancel: async () => { await run('abort') },
        // In seconds, 300 at most. Configuration mode stays: it is confirmed from there.
        apply: async () => { await run('commit confirmed 300', LONG) },
        keep: async () => {
            await run('commit', LONG)
            await cli.run('end')
        },
        undo: async () => undefined,
    }
}

function nxos (cli: CliRunner, setup: DeviceSetup): PushDevice {
    const checkpoint = name()
    const lines = stepsThat(setup, 'configuration').flatMap(configurationLines)
    const run = strictly(cli, CLI_PROBLEM)
    const current = async () => (await run('show running-config', LONG)).split('\n').map(line => line.trim())
    /** `grpc port 50051` replaces `grpc port 57400`. */
    const setting = (line: string) => line.replace(/ \d+$/, ' ')
    const undo = async () => {
        await run(`rollback running-config checkpoint ${checkpoint}`, LONG)
        await cli.run(`no checkpoint ${checkpoint}`)
    }
    return {
        trialMinutes: null,
        keepNote: 'Keeping it also saves the running configuration ("copy running-config startup-config"). The switch\'s own certificate lasts one day: do the second and third step above after this.',
        open: async () => openCli(cli),
        preview: async () => {
            const has = await current()
            return lines.filter(line => !has.includes(line)).flatMap(line => [
                ...has.filter(old => / \d+$/.test(line) && old !== line && setting(old) === setting(line)).map(old => `- ${old}`), `+ ${line}`,
            ]).join('\n')
        },
        cancel: async () => undefined,
        apply: async () => {
            await run(`checkpoint ${checkpoint}`, LONG)
            try {
                await run('configure terminal')
                for (const line of lines) { await run(line, LONG) }
                await run('end')
            } catch (error) {
                await cli.run('end')
                await undo()
                throw error
            }
        },
        keep: async () => {
            await run('copy running-config startup-config', LONG)
            await cli.run(`no checkpoint ${checkpoint}`)
        },
        undo,
    }
}

// ─── Nokia ──────────────────────────────────────────────────────────

const NOKIA_PROMPT = /^\*?[A-Z](:\d+)?:([\w.-]+@)?[\w.-]+# ?$/
const SRL_CONTEXT = /^--\{.*\}--\[.*\]--$/
const SRL_PROBLEM = /^\s*(parsing error|error\b|failed|syntax error|.*unknown token)/im
const SROS_CONTEXT = /^[!*]*(\((ex|gl|pr|ro)\))?\[.*\]$/
const SROS_PROBLEM = /^\s*(minor|major|critical|error):/im

function srlinux (cli: CliRunner, setup: DeviceSetup): PushDevice {
    const run = strictly(cli, SRL_PROBLEM)
    return {
        trialMinutes: 10,
        keepNote: 'Keeping it also saves the running configuration ("save startup").',
        open: async () => {
            await cli.start()
            await cli.run('environment cli-engine type basic')
            await run('enter candidate private')
        },
        preview: async () => {
            for (const line of stepsThat(setup, 'configuration').flatMap(configurationLines)) { await run(line) }
            const difference = await run('diff')
            if (difference) { await run('commit validate', LONG) }
            return difference
        },
        cancel: async () => { await run('discard now') },
        apply: async () => { await run('commit confirmed', LONG) },
        keep: async () => {
            await run('tools system configuration confirmed-accept', LONG)
            await run('save startup', LONG)
        },
        undo: async () => { await run('tools system configuration confirmed-reject', LONG) },
    }
}

function sros (cli: CliRunner, setup: DeviceSetup): PushDevice {
    const run = strictly(cli, SROS_PROBLEM)
    const leave = async () => {
        await run('exit all')
        await run('quit-config')
    }
    return {
        trialMinutes: 5,
        keepNote: 'Keeping it also saves the configuration ("admin save").',
        open: async () => {
            await cli.start()
            // Only the MD-CLI has the user in its prompt.
            if (!cli.prompt.includes('@')) { await cli.run('/!md-cli') }
            if (!cli.prompt.includes('@')) { throw new Error('This router doesn\'t offer the MD-CLI, which the configuration needs.') }
            await cli.run('environment more false')
            await cli.run('environment progress-indicator admin-state disable')
            await run('edit-config private')
        },
        preview: async () => {
            for (const line of stepsThat(setup, 'configuration').flatMap(configurationLines)) { await run(line) }
            await run('/configure')
            const difference = await run('compare')
            if (difference) { await run('validate', LONG) }
            return difference
        },
        cancel: async () => {
            await run('discard')
            await leave()
        },
        apply: async () => { await run('commit confirmed 5', LONG) },
        keep: async () => {
            await run('commit confirmed accept', LONG)
            await leave()
            await run('admin save', LONG)
        },
        undo: async () => {
            await run('commit confirmed cancel', LONG)
            await leave()
        },
    }
}

interface Kind extends PromptLooks {
    device: (cli: CliRunner, setup: DeviceSetup) => PushDevice
    terminal?: string
}

const KINDS: Partial<Record<Vendor, Kind>> = {
    'juniper-junos': { device: junos, prompt: JUNOS_PROMPT, context: JUNOS_CONTEXT },
    arista: { device: eos, prompt: CLI_PROMPT },
    'cisco-iosxr': { device: iosxr, prompt: CLI_PROMPT },
    'cisco-nxos': { device: nxos, prompt: CLI_PROMPT },
    // Its command line draws a bar below the prompt, unless the terminal can't.
    'nokia-srlinux': { device: srlinux, prompt: NOKIA_PROMPT, context: SRL_CONTEXT, terminal: 'dumb' },
    'nokia-sros': { device: sros, prompt: NOKIA_PROMPT, context: SROS_CONTEXT },
}

export function terminalFor (vendor: GnmiProfileOptions['vendor']): string {
    return KINDS[vendor ?? 'other']?.terminal ?? 'vt100'
}

/** The steps for this vendor over that command line. */
export function pushDevice ({ vendor, setup, quiet }: { vendor: GnmiProfileOptions['vendor'], setup: DeviceSetup, quiet?: Quiet }, cli: Cli): { device: PushDevice, runner: CliRunner } {
    const kind = KINDS[vendor ?? 'other']
    if (!kind) { throw new Error('NexTerm can\'t set up this kind of device.') }
    const runner = new CliRunner(cli, kind, quiet)
    return { device: kind.device(runner, setup), runner }
}
