import { GnmiProfileOptions } from './api'

/** Commands to copy together. */
export interface SetupStep {
    title: string
    commands: string
    /** What NexTerm can do itself over SSH. The others are for the user. */
    does?: 'certificate' | 'configuration'
    /** Only from this release on. */
    from?: [number, number]
}

/** What to configure on a device so that it streams to NexTerm. */
export interface DeviceSetup {
    steps: SetupStep[]
    /** Shows on the device whether it worked. */
    check?: string
    notes: string[]
    /** What the user has to do before NexTerm can push the rest. */
    first?: string
}

type Vendor = NonNullable<GnmiProfileOptions['vendor']> // eslint-disable-line @typescript-eslint/no-type-alias

/** The port that gNMI usually has. */
export const USUAL_PORTS: Partial<Record<Vendor, number>> = {
    arista: 6030,
    'cisco-iosxr': 57400,
    'cisco-nxos': 50051,
    'juniper-junos': 32767,
    'nokia-srlinux': 57400,
    'nokia-sros': 57400,
}

/** Those that can stream without asking for a username and password. */
const LOGIN_CAN_BE_OFF: Vendor[] = ['juniper-junos', 'nokia-srlinux']

export function loginCanBeOff (vendor: GnmiProfileOptions['vendor']): boolean {
    return !!vendor && LOGIN_CAN_BE_OFF.includes(vendor)
}

/** NX-OS has no gRPC without TLS. */
export function encryptionCanBeOff (vendor: GnmiProfileOptions['vendor']): boolean {
    return vendor !== 'cisco-nxos'
}

export const OPEN_TO_ALL = 'Everyone who reaches this port can then read the device, and may change its configuration. Let only this computer in, by an access list for the port.'

const lines = (...all: string[]) => all.join('\n')

/**
 * The configuration for a vendor, with the port and the name of the device
 * filled in. `encrypted` is with TLS; without it is for a lab, and so is
 * `login` false (where the device has that). Null for a vendor it doesn't know.
 */
export function deviceSetup ({ vendor, host, port }: Pick<GnmiProfileOptions, 'vendor' | 'port'> & { host?: string }, encrypted: boolean, login = true): DeviceSetup | null {
    const p = port ?? USUAL_PORTS[vendor ?? 'other']
    const given = host?.trim().replace(/^\[(.*)\]$/, '$1')
    const name = given ? given : 'switch-1.example.net'
    const isAddress = /^[\d.]+$|:/.test(name)
    switch (vendor) {
        case 'juniper-junos': {
            // With TLS there are many: short lines, what matters is at their end.
            const service = 'system services extension-service request-response grpc'
            const common = [...login ? [] : ['set skip-authentication'], 'set max-connections 10', 'set grpc-keep-alive 60', 'top', 'commit confirmed 5']
            return {
                steps: encrypted ? [
                    { title: 'Make a certificate (operational mode)', does: 'certificate', commands: lines(
                        'request security pki generate-key-pair certificate-id nexterm size 2048 type rsa',
                        `request security pki local-certificate generate-self-signed certificate-id nexterm subject "CN=${name}" ${isAddress ? name.includes(':') ? 'ipv6-address' : 'ip-address' : 'domain-name'} ${name}`,
                    ) },
                    { title: 'Turn on streaming (configuration mode)', does: 'configuration', commands: lines(
                        `edit ${service}`,
                        'delete clear-text',
                        `set ssl port ${p}`,
                        'set ssl local-certificate nexterm',
                        'set ssl use-pki',
                        'set ssl hot-reloading',
                        ...common,
                    ) },
                ] : [
                    { title: 'Turn on streaming (configuration mode)', does: 'configuration', commands: lines(
                        `set ${service} clear-text port ${p}`,
                        ...login ? [] : [`set ${service} skip-authentication`],
                        `set ${service} max-connections 10`,
                        `set ${service} grpc-keep-alive 60`,
                        'commit confirmed 5',
                    ) },
                    ...login ? [] : [{ title: 'Only if other tools in the lab need NETCONF, or SSH as root (telemetry needs neither)', commands: lines(
                        'set system services netconf ssh',
                        'set system services ssh root-login allow',
                        'commit confirmed 5',
                    ) }],
                ],
                check: lines(`show system connections | match ${p}`, 'show agent sensors'),
                notes: [
                    ...login ? [] : [
                        OPEN_TO_ALL,
                        'Junos OS Evolved: in a release without the fix for CVE-2026-102012, everyone who reaches the port can also stop gRPC. The Juniper advisory JSA112250 has the fixed releases; there is none for 23.4X100.',
                        'The CLI may not offer "skip-authentication" with Tab: type it in full. To ask for a login again: "delete system services extension-service request-response grpc skip-authentication".',
                    ],
                    'Type "commit" within 5 minutes once the connection test works; otherwise the device goes back by itself.',
                    'max-connections is 5 unless set, for all collectors together. grpc-keep-alive clears connections whose other end is gone; they count too.',
                    encrypted
                        ? 'When the management port has its own routing instance, add "set routing-instance mgmt_junos" before "top".'
                        : `When the management port has its own routing instance, add "set ${service} routing-instance mgmt_junos".`,
                    ...encrypted ? ['"delete clear-text" ends the access without TLS: other collectors that use it must change to TLS too. When there was none it says "statement not found": that is fine.', 'use-pki needs Junos OS Evolved 22.2R1 or a Junos of that time. Before, the certificate is one of "security certificates local".'] : [],
                ],
            }
        }
        case 'arista':
            return {
                steps: encrypted ? [
                    { title: 'Make a certificate', does: 'certificate', commands: `security pki certificate generate self-signed nexterm.crt key nexterm.key generate rsa 2048 parameters common-name ${name}` },
                    { title: 'Turn on streaming (configuration mode)', does: 'configuration', commands: lines(
                        'management security',
                        '   ssl profile nexterm',
                        '      certificate nexterm.crt key nexterm.key',
                        'management api gnmi',
                        '   transport grpc default',
                        '      ssl profile nexterm',
                        `      port ${p}`,
                    ) },
                ] : [{ title: 'Turn on streaming (configuration mode)', does: 'configuration', commands: lines('management api gnmi', '   transport grpc default', `      port ${p}`) }],
                check: 'show management api gnmi',
                notes: [
                    'When the management port is in a VRF, add "vrf MGMT" (its name) below "transport grpc default".',
                    'For paths of EOS itself (eos_native:/Sysdb/…), add "provider eos-native" below "management api gnmi".',
                    'Save it with "write memory" once the connection test works.',
                ],
            }
        case 'cisco-iosxr': {
            const recent: SetupStep = { title: 'From IOS XR 26.4.1, which refuses the form above', does: 'configuration', from: [26, 4], commands: lines(
                'grpc', ' server nexterm', `  port ${p}`, '  address-family ipv4', '  ssl-profile-id system_default_profile', '  services GNMI', 'commit',
            ) }
            return {
                steps: [
                    { title: encrypted ? 'Up to IOS XR 26.3 (configuration mode)' : 'Turn on streaming (configuration mode)', does: 'configuration', commands: lines('grpc', ` port ${p}`, ...encrypted ? [] : [' no-tls'], ' address-family ipv4', 'commit') },
                    ...encrypted ? [recent] : [],
                ],
                check: 'show grpc',
                notes: [
                    ...encrypted ? ['The router makes its own certificate.', 'A client certificate instead of a password (up to IOS XR 26.3): "tls-mutual" and "certificate-authentication" below "grpc". The common name of the certificate is the user.'] : ['Up to IOS XR 26.3. From 26.4.1 use the encrypted form.'],
                    'When the management port is in a VRF, add "vrf MGMT" (its name) below "grpc".',
                ],
            }
        }
        case 'cisco-nxos':
            return {
                steps: [
                    { title: 'Turn on streaming (configuration mode)', does: 'configuration', commands: lines('feature openconfig', 'feature grpc', `grpc port ${p}`, 'grpc gnmi max-concurrent-calls 16') },
                    { title: 'Make a certificate that lasts (on a computer)', commands: lines(
                        `openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=${name}" -keyout nexterm.key -out nexterm.pem`,
                        'openssl pkcs12 -export -out nexterm.pfx -inkey nexterm.key -in nexterm.pem -certfile nexterm.pem',
                    ) },
                    { title: 'Use it (copy nexterm.pfx to bootflash: first)', commands: lines(
                        'crypto ca trustpoint nexterm', 'exit', 'crypto ca import nexterm pkcs12 bootflash:nexterm.pfx <its password>', 'grpc certificate nexterm',
                    ) },
                ],
                check: 'show grpc gnmi service statistics',
                notes: [
                    'NX-OS always encrypts. Its own certificate is valid for one day, then gRPC stops: hence the second and third step.',
                    'A client certificate instead of a password: "grpc client root certificate <trustpoint of your CA>".',
                    'gRPC listens in the management VRF. For the ports of the switch itself: "grpc use-vrf default".',
                    'Save it with "copy running-config startup-config" once the connection test works.',
                ],
            }
        case 'nokia-srlinux': {
            const server = '/ system grpc-server mgmt'
            return {
                steps: [
                    ...encrypted ? [
                        { title: 'Make a certificate (it prints a key and a certificate)', commands: `tools system tls generate-self-signed common-name ${name}` },
                        { title: 'Put them into a TLS profile (candidate mode)', commands: lines(
                            '/ system tls server-profile nexterm key "<the key>"',
                            '/ system tls server-profile nexterm certificate "<the certificate>"',
                            '/ system tls server-profile nexterm authenticate-client false',
                        ) },
                    ] : [],
                    { title: 'Turn on streaming (candidate mode)', does: 'configuration', commands: lines(
                        `${server} admin-state enable`, `${server} network-instance mgmt`, `${server} port ${p}`,
                        ...encrypted ? [`${server} tls-profile nexterm`] : [],
                        `${server} services [ gnmi ]`, ...login ? [] : [`${server} metadata-authentication false`], 'commit stay',
                    ) },
                ],
                check: 'info from state system grpc-server mgmt',
                first: encrypted ? 'Make the certificate and its TLS profile "nexterm" yourself first: the first two steps above.' : undefined,
                notes: [
                    ...login ? [] : [OPEN_TO_ALL, `To ask for a login again: "${server} metadata-authentication true".`],
                    ...encrypted ? [] : ['When this server has a TLS profile already: "delete / system grpc-server mgmt tls-profile".'],
                    'Before SR Linux 24.3.1 this is under "system gnmi-server".',
                ],
            }
        }
        case 'nokia-sros':
            return {
                steps: [{ title: 'Turn on streaming (MD-CLI, edit-config private)', does: 'configuration', commands: lines(
                    encrypted ? '/configure system grpc tls-server-profile "nexterm"' : '/configure system grpc allow-unsecure-connection',
                    '/configure system grpc gnmi admin-state enable', '/configure system grpc admin-state enable', 'commit',
                ) }],
                first: encrypted ? 'Make the TLS profile "nexterm" with the router\'s certificate yourself first.' : undefined,
                notes: [
                    'The user needs access to gRPC: "/configure system security user-params local-user user "NAME" access grpc true".',
                    ...encrypted ? ['The TLS profile with the router\'s certificate is under "/configure system security tls server-tls-profile".'] : [],
                    ...p === USUAL_PORTS['nokia-sros'] ? [] : [`Another port than 57400: "/configure system grpc listening-port ${p}".`],
                ],
            }
        default:
            return null
    }
}
