const SECTION_HEADER = /^(suggested commands|commands|next commands)(\s*\([^)]*\))?\s*:?$/i

/**
 * Pick the lines of a reply that are suggested commands: the items under a
 * "Suggested commands:" header (plain, **bold** or ### heading), plus any
 * other line `looksLikeCommand` accepts. A blank line ends the section only
 * once it has items — a blank right after the header used to end the whole
 * scan, dropping every suggestion. Code-fence markers and lead-in lines
 * ending in ":" are never commands.
 */
/**
 * A sentence whose first word happens to be a command name: "Uptime and any
 * reboot around Dec 11" matched the `uptime` prefix and became a card.
 * Commands are typed in lower case; one quoted in code is judged by the code.
 */
function readsAsProse (item: string): boolean {
    return !item.includes('`') && /^[A-Z][a-z]/.test(item)
}

export function extractSuggestedCommandLines (content: string, looksLikeCommand: (line: string) => boolean): string[] {
    const lines: string[] = []
    let inSection = false
    let sectionHasItems = false
    for (const raw of content.split(/\r?\n/)) {
        const line = raw.trim()
        if (!line) {
            if (inSection && sectionHasItems) {
                inSection = false
            }
            continue
        }
        const headerText = line.replace(/^[#>\s]+/, '').replace(/[*_]/g, '').trim()
        if (SECTION_HEADER.test(headerText)) {
            inSection = true
            sectionHasItems = false
            continue
        }
        if (line.startsWith('```')) {
            continue
        }
        const item = line.replace(/^[-*•]+\s*/, '').replace(/^\d+[.)]\s*/, '').trim()
        if (!item || item.endsWith(':')) {
            continue
        }
        if (inSection || !readsAsProse(item) && looksLikeCommand(item)) {
            lines.push(item)
            sectionHasItems = sectionHasItems || inSection
        }
    }
    return lines
}
