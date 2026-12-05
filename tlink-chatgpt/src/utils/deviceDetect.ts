// A prompt line: `root@la-q5130-05:~#`, `[vrf:none] root@host:~#`, `admin@r1>`,
// or a bare CLI prompt `router1#` / `sw1>`. Must end with the prompt character,
// so "Last login: …", "Warning: …" and "Password:" never match.
const USER_HOST_PROMPT = /[\w.-]+@([a-z0-9][\w.-]*?)(?::\S*)?\s?[>#$%]$/i
const BARE_PROMPT = /^([a-z][\w.-]{2,})[>#]$/i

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
            const host = USER_HOST_PROMPT.exec(line)?.[1] ?? BARE_PROMPT.exec(line)?.[1]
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

/** True for a shell/CLI prompt line such as `root@host:~#`, `admin@r1>` or `router1#`. */
export function isPromptLine (line: string): boolean {
    const trimmed = line.trim()
    return USER_HOST_PROMPT.test(trimmed) || BARE_PROMPT.test(trimmed)
}
