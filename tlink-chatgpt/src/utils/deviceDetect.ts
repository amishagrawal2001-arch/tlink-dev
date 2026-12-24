/**
 * The host in a prompt such as `root@qfx-01:~#`, `[vrf:none] root@host:~#` or
 * `admin@r1>`. It must end with the prompt character, so "Last login: …",
 * "Warning: …" and "Password:" never count.
 *
 * It can follow output without a newline at its end, such as a JSON file on
 * one line, so this reads the last word: a pattern for the whole line takes
 * minutes on a very long one.
 */
function userHostPrompt (line: string): string | undefined {
    if (!/[>#$%]$/.test(line)) {
        return undefined
    }
    const words = line.slice(0, -1).replace(/\s$/, '').split(/\s/)
    return /[\w.-]@([a-z0-9][\w.-]*)(?::|$)/i.exec(words[words.length - 1])?.[1]
}

// A bare CLI prompt: `router1#`, `sw1>`.
// IOS XR puts the node in front of the hostname: `RP/0/RP0/CPU0:router#`.
const XR_NODE = String.raw`(?:(?:RP|RSP|LC)/\d+/\w+/CPU\d+:)?`
const BARE_PROMPT = new RegExp(String.raw`^${XR_NODE}([a-z][\w.-]{2,})[>#]$`, 'i')
// IOS / EOS / NX-OS / IOS XR configuration mode: `sw1(config)#`, `sw1(config-if)#`,
// `sw1(config-s-tlink-)#`, `sw1(config-dual-stage)#`, `RP/0/RP0/CPU0:r1(config-if)#`.
const CONFIG_MODE_PROMPT = new RegExp(String.raw`^${XR_NODE}[a-z][\w.-]{2,}\([\w./:-]+\)#$`, 'i')
// Local shells' default prompts: fish `user@host ~/dev>`, `user@host /p/t/x (main)>`
// and after a failed command `user@host ~ [127]>` (`[1|0]` for a pipeline);
// zsh on macOS `user@host ~ %` / `user@host tlink-dev %`. One word for the
// folder, so an output line such as `user@host disk usage 95%` isn't one.
const LOCAL_SHELL_PROMPT = /^[\w.-]+@[\w.-]+ \S+(?: \([^)\s]*\))?(?: \[\d+(?:\|\d+)*\])? ?[>#$%]$/
// zsh without a configuration: `host%`, `host#` as root.
const ZSH_BARE_PROMPT = /^[a-z][\w.-]{2,}%$/i
// A Junos CLI prompt, after `{master:0}` on a multi-RE box: `admin@r1>`, `admin@r1#`.
const JUNOS_CLI_PROMPT = /^(?:\{[^}]*\}\s*)?[\w.-]+@[\w.-]+[>#]$/
// `bash-5.1#`, `sh-4.2#`: a shell, though shaped like `router1#`.
const SHELL_NAME_PROMPT = /^-?(?:ba|z|k|c|tc)?sh(?:-[\d.]+)?[#$]$/
// Other systems' default shell prompts: RHEL/Fedora bash `[user@host ~]$`;
// macOS bash `Mac:~ user$`; PowerShell `PS C:\Users\a>` (pwsh `PS /home/a>`);
// cmd.exe `C:\Users\a>`; oh-my-zsh's default theme `➜  dev git:(main) ✗`.
const OTHER_SHELL_PROMPTS = [
    /^\[[\w.-]+@[\w.-]+ [^\]\s]+\] ?[#$]$/,
    /^[\w.-]+:\S+ [\w.-]+[#$]$/,
    /^PS (?:[A-Za-z]:\\|\/|~)[^<>|"]*>$/,
    /^[A-Za-z]:\\[^<>|"]*>$/,
    /^➜ +\S+(?: git:\([^)\s]*\))?(?: ✗)?$/,
]

// This device's own Junos version, from its login banner
// (`--- JUNOS 25.2X100-D20.6-EVO Linux …`) or `show version` (`Junos: 23.4R2.13`).
// Line-anchored, so a neighbour's "System Description: … JUNOS 21.4R3" in
// LLDP output doesn't count.
const JUNOS_VERSION_LINE = /^(?:---\s*)?JUNOS\s+([0-9][\w.-]*)|^Junos:\s+([0-9][\w.-]*)/i

/** Labels the old detector produced from non-prompt lines; treated as unset. */
export const BAD_DEVICE_LABEL = /^(login|password|warning|last|error|welcome|note)$/i

export interface DetectedDeviceInfo {
    hostname?: string
    junosVersion?: string
}

/** Most recent hostname and Junos version in captured terminal output. */
export function detectDeviceInfo (output: string): DetectedDeviceInfo {
    const found: DetectedDeviceInfo = {}
    const lines = output.split(/\r?\n/)
    for (let i = lines.length - 1; i >= 0 && !(found.hostname && found.junosVersion); i--) {
        const line = lines[i].trim()
        if (!found.hostname) {
            const host = userHostPrompt(line) ?? BARE_PROMPT.exec(line)?.[1]
            if (host) {
                found.hostname = host
            }
        }
        if (!found.junosVersion) {
            const match = JUNOS_VERSION_LINE.exec(line)
            const version = match?.[1] ?? match?.[2]
            if (version) {
                found.junosVersion = version
            }
        }
    }
    return found
}

/** The device types the chat knows (its Device type setting). */
export type DeviceOs = 'junos' | 'evo' | 'onie' | 'ios' | 'ios-xe' | 'ios-xr' | 'nx-os' | 'eos'

const DEVICE_OS_VENDOR: Record<DeviceOs, 'juniper' | 'cisco' | 'arista'> = {
    junos: 'juniper',
    evo: 'juniper',
    onie: 'juniper',
    ios: 'cisco',
    'ios-xe': 'cisco',
    'ios-xr': 'cisco',
    'nx-os': 'cisco',
    eos: 'arista',
}

// Lines a device prints about itself: its login banner, `show version`, its
// prompt. Matched from the start of the line, so the indented neighbour
// descriptions in LLDP/CDP output don't count.
const ONIE_PROMPT = /^ONIE:\S*\s*#/
const IOS_XR_LINE = /^Cisco IOS XR Software\b/i
const IOS_XE_LINE = /^Cisco IOS XE Software\b/i
const IOS_LINE = /^Cisco IOS Software\b/i
const IOS_XE_IMAGE = /IOS[-_ ]?XE|X86_64_LINUX_IOSD/i
const NX_OS_LINE = /^Cisco Nexus Operating System \(NX-OS\) Software|^\s*NXOS: version\b/i
const EOS_LINE = /^Arista (?:DCS|CCS|vEOS|cEOS)\b|^Software image version:\s*\d/i

/**
 * The device type a terminal's own output shows, from the most recent line
 * that identifies one; null when nothing does (no banner or `show version`
 * in its scrollback).
 */
export function detectDeviceOs (output: string): DeviceOs | null {
    const lines = output.split(/\r?\n/).map(line => line.trimEnd())
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]
        if (ONIE_PROMPT.test(line)) {
            return 'onie'
        }
        const junos = JUNOS_VERSION_LINE.exec(line)
        if (junos) {
            // The match ends with the version, e.g. 25.2X100-D20.6-EVO.
            return /EVO/i.test(junos[0]) ? 'evo' : 'junos'
        }
        if (IOS_XR_LINE.test(line)) {
            return 'ios-xr'
        }
        if (IOS_XE_LINE.test(line)) {
            return 'ios-xe'
        }
        if (IOS_LINE.test(line)) {
            // IOS XE's `show version` prints "Cisco IOS XE Software" and then
            // a "Cisco IOS Software [Amsterdam] … IOSXE" line.
            const above = lines.slice(Math.max(0, i - 2), i)
            return IOS_XE_IMAGE.test(line) || above.some(prev => IOS_XE_LINE.test(prev)) ? 'ios-xe' : 'ios'
        }
        if (NX_OS_LINE.test(line)) {
            return 'nx-os'
        }
        if (EOS_LINE.test(line)) {
            return 'eos'
        }
    }
    return null
}

/**
 * The device type to use for one terminal: the chat's setting, unless the
 * terminal's own output shows another vendor, or (Juniper) shows Junos, EVO
 * or ONIE, which its banner and prompt tell apart reliably. Within Cisco the
 * setting wins: CDP neighbour details print "Cisco IOS Software" lines too.
 *
 * The result picks how commands are sent (`| no-more`, `cli -c`), not what
 * is allowed: the remote host writes the output this reads, so the caller
 * intersects the two device types' allowlists (intersectAllowlists) and
 * detection can only narrow the user's setting.
 */
export function terminalDeviceOs (detected: DeviceOs | null, chosen: DeviceOs): DeviceOs {
    if (!detected || detected === chosen) {
        return chosen
    }
    if (DEVICE_OS_VENDOR[detected] !== DEVICE_OS_VENDOR[chosen] || DEVICE_OS_VENDOR[detected] === 'juniper') {
        return detected
    }
    return chosen
}

/** True for a bare CLI prompt (`router1#`, `sw1>`, `RP/0/RP0/CPU0:router1#`), as IOS, EOS, NX-OS and IOS XR show; Junos shows `user@host>`. */
export function isBareCliPrompt (line: string): boolean {
    return BARE_PROMPT.test(line.trim())
}

/** True for a shell/CLI prompt line such as `root@host:~#`, `admin@r1>`, `router1#`, `router1(config-if)#`, fish's `user@host ~ [127]>`, zsh's `user@host ~ %`, `[user@host ~]$` or `PS C:\Users\a>`. */
export function isPromptLine (line: string): boolean {
    const trimmed = line.trim()
    return !!userHostPrompt(trimmed) || BARE_PROMPT.test(trimmed) || CONFIG_MODE_PROMPT.test(trimmed) ||
        LOCAL_SHELL_PROMPT.test(trimmed) || SHELL_NAME_PROMPT.test(trimmed) || ZSH_BARE_PROMPT.test(trimmed) ||
        OTHER_SHELL_PROMPTS.some(pattern => pattern.test(trimmed))
}

/**
 * True at a network device's own CLI prompt (`sw1#`, `sw1>`,
 * `sw1(config-if)#`, `admin@r1>`), where a pipe stage can only be an output
 * filter. False for any shell, and for a prompt it can't place.
 */
export function isDeviceCliPrompt (line: string): boolean {
    const trimmed = line.trim()
    return !SHELL_NAME_PROMPT.test(trimmed) && (BARE_PROMPT.test(trimmed) || CONFIG_MODE_PROMPT.test(trimmed) || JUNOS_CLI_PROMPT.test(trimmed))
}
