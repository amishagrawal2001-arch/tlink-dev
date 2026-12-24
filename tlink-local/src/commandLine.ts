import * as shellQuote from 'shell-quote'

/** Windows' own rules: a backslash is a plain character, except in front of a double quote. */
function splitForWindows (text: string): string[] {
    const args: string[] = []
    let current: string | null = null
    let inQuotes = false
    for (const [part, backslashes, quote] of text.matchAll(/(\\*)(")|\\+|\s+|[^\\"\s]+/g)) {
        if (quote) {
            current = (current ?? '') + '\\'.repeat(Math.floor(backslashes.length / 2))
            if (backslashes.length % 2) {
                current += '"'
            } else {
                inQuotes = !inQuotes
            }
        } else if (/^\s/.test(part) && !inQuotes) {
            if (current !== null) {
                args.push(current)
            }
            current = null
        } else {
            current = (current ?? '') + part
        }
    }
    return current === null ? args : [...args, current]
}

function quoteForWindows (arg: string): string {
    if (arg && !/[\s"]/.test(arg)) {
        return arg
    }
    const inside = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&')
    return `"${inside}"`
}

/** The program and its arguments in a command line. It runs without a shell, so `$HOME`, `*` and `|` stay as they are. */
export function splitCommandLine (text: string, windows: boolean): string[] {
    if (windows) {
        return splitForWindows(text)
    }
    return shellQuote.parse(text, name => `$${name}`).map((part: any) => {
        if (typeof part === 'string') {
            return part
        }
        return part.pattern ?? part.op ?? `#${part.comment}`
    })
}

/** The command line that `splitCommandLine` splits into these. */
export function joinCommandLine (args: string[], windows: boolean): string {
    return windows ? args.map(quoteForWindows).join(' ') : shellQuote.quote(args)
}
