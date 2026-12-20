/**
 * The error for an SFTP open that got no answer. A server that doesn't offer
 * SFTP refuses the "sftp" subsystem, but russh doesn't report the refusal:
 * it waits for the SFTP version reply until the timeout. Junos and Junos EVO
 * refuse it unless `system services ssh sftp-server` is set.
 */
export function sftpNoReplyMessage (host: string, timeoutMs: number): string {
    const seconds = Math.round(timeoutMs / 1000)
    return [
        `No SFTP reply from ${host || 'the server'} after ${seconds} s. The server is probably not offering SFTP:`,
        'on Junos and Junos EVO, turn it on with "set system services ssh sftp-server";',
        'on other servers, add an sftp Subsystem line to sshd_config. Then open the SFTP panel again.',
    ].join(' ')
}
