/** The error for an SFTP open that got no answer at all. (A refusal comes back at once.) */
export function sftpNoReplyMessage (host: string, timeoutMs: number): string {
    const seconds = Math.round(timeoutMs / 1000)
    return `No answer from ${host || 'the server'} to the SFTP request after ${seconds} s. The server may be busy or the connection slow: open the SFTP panel again to try once more.`
}

/**
 * The error for a server that has no SFTP service and no shell to use in its
 * place (see ShellFiles). Junos and Junos EVO refuse SFTP unless `system
 * services ssh sftp-server` is set; a login without shell access there can't
 * run commands either.
 */
export function noFileAccessMessage (host: string, reason: string): string {
    return [
        `${host || 'The server'} doesn't offer SFTP, and this login couldn't use shell commands in its place (${reason}).`,
        'Turn SFTP on: on Junos and Junos EVO with "set system services ssh sftp-server",',
        'on other servers with an sftp Subsystem line in sshd_config. Then open the SFTP panel again.',
    ].join(' ')
}
