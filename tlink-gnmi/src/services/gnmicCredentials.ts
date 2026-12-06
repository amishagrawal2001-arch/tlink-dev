/** gnmic reads any of its flags from `GNMIC_<FLAG>`: this is `--password`. */
export const GNMIC_PASSWORD_ENV = 'GNMIC_PASSWORD'

/**
 * The environment to run gnmic with: the app's own, plus the profile's
 * password. The password goes there rather than on the command line
 * (`-p`) because any user on this computer can list a process's arguments
 * (`ps`), while its environment is visible only to the same user.
 * Without a password nothing is added (gnmic then connects without one,
 * as before).
 */
// eslint-disable-next-line no-undef
export function gnmicEnv (password: string | undefined, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    return password ? { ...base, [GNMIC_PASSWORD_ENV]: password } : base
}
