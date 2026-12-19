/**
 * Expands a leading `~` (alone, or followed by / or \) to the home directory.
 *
 * Paths that are later passed through shell-quote must be expanded first:
 * shell-quote 1.12 escapes a leading `~`, so `cd ~/work` would become
 * `cd \~/work` and the shell would look for a folder literally named `~`.
 * `~user` forms are left alone.
 */
export function expandHomeDir (value: string, home: string | undefined): string {
    if (!home || !value.startsWith('~')) {
        return value
    }
    if (value === '~') {
        return home
    }
    const next = value[1]
    if (next !== '/' && next !== '\\') {
        return value
    }
    return home.replace(/[\\/]+$/, '') + value.slice(1)
}
