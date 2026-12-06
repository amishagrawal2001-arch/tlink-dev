// Pure text for the "replace existing files?" question asked before an SFTP upload
// (no Angular), unit-tested in tests/sftpReplacePrompt.spec.ts.

export interface ReplacePromptText {
    message: string
    detail: string
}

/** `names` are the files that already exist, as the user should see them (relative paths). */
export function replacePromptText (names: string[], maxListed = 5): ReplacePromptText {
    const count = names.length
    const listed = names.slice(0, maxListed)
    if (count > maxListed) {
        listed.push(`and ${count - maxListed} more`)
    }
    return {
        message: count === 1 ? 'Replace 1 existing file?' : `Replace ${count} existing files?`,
        detail: listed.join('\n'),
    }
}
