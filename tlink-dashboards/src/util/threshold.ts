import { TileThreshold } from '../api'

/** Whether a value crosses the threshold. Without a number to compare to (an emptied field) it never does. */
export function evaluateThreshold (v: number, t: TileThreshold): boolean {
    if (!Number.isFinite(t.value)) { return false }
    switch (t.op) {
        case '>': return v > t.value
        case '>=': return v >= t.value
        case '<': return v < t.value
        case '<=': return v <= t.value
        case '==': return v === t.value
    }
}

const PREFIXES = ['', 'k', 'M', 'G', 'T', 'P']

/** The number in "8G", "1.5 Mbps", "80 %" or "2GiB"; null when it isn't one. */
export function parseAmount (text: string): number | null {
    const m = /^\s*(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*(?:([kKMGTP])(i?))?\s*(?:bps|bit\/s|B\/s|B|pps|fps|\/s|%|°C)?\s*$/.exec(text.replace(/,/g, ''))
    if (!m) { return null }
    // An unmatched group is undefined.
    const [, number, prefix, binary] = m as unknown as [string, string, string | undefined, string | undefined]
    const power = prefix ? PREFIXES.indexOf(prefix === 'K' ? 'k' : prefix) : 0
    return Number(number) * (binary ? 1024 : 1000) ** power
}

/** 8000000000 as "8G", but only where that is the same number. */
export function amountText (n: number): string {
    if (!Number.isFinite(n)) { return '' }
    for (let power = PREFIXES.length - 1; power > 0; power--) {
        const short = Number((n / 1000 ** power).toFixed(3))
        if (Math.abs(short) >= 1 && Math.abs(short) < 1000 && Math.abs(n) >= 10_000 && Math.abs(short * 1000 ** power - n) < 1e-6 * Math.abs(n)) {
            return `${short}${PREFIXES[power]}`
        }
    }
    return String(n)
}
