/** The app the bundled Quick Actions were written for; replaced at install. */
export const BUNDLED_WORKFLOW_EXECUTABLE = '/Applications/Tlink.app/Contents/MacOS/tlink'

/** `value` as one /bin/sh word. */
export function shellQuote (value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`
}

function xmlEscape (value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * A Quick Action's document.wflow with its shell command pointed at
 * `executable`, the app installing it. The bundled workflows name a fixed
 * /Applications/Tlink.app path, but the app installs as NexTerm.app (or
 * wherever the user put it), so the action ran nothing. Throws if the
 * workflow doesn't contain the expected command, rather than installing a
 * Quick Action that can't work.
 */
export function pointWorkflowAt (documentXml: string, executable: string): string {
    if (!documentXml.includes(BUNDLED_WORKFLOW_EXECUTABLE)) {
        throw new Error('The bundled Quick Action does not contain the expected command')
    }
    return documentXml.split(BUNDLED_WORKFLOW_EXECUTABLE).join(xmlEscape(shellQuote(executable)))
}
