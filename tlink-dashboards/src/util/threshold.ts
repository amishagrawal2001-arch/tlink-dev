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
