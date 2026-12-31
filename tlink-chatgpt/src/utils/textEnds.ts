// Cutting characters off the ends of a text in one pass. A pattern such as
// /-+$/ looks at a long run of dashes once from each of its characters when
// something else follows it: 100,000 of them hold up the window for seconds.

/** `text` without the characters `cut` matches (one character at a time) at its end. */
export function trimEndOf (text: string, cut: RegExp): string {
    let end = text.length
    while (end > 0 && cut.test(text[end - 1])) {
        end--
    }
    return text.slice(0, end)
}

/** `text` without the characters `cut` matches (one character at a time) at either end. */
export function trimBothOf (text: string, cut: RegExp): string {
    const rest = trimEndOf(text, cut)
    let start = 0
    while (start < rest.length && cut.test(rest[start])) {
        start++
    }
    return rest.slice(start)
}
