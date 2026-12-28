import { Marked } from 'marked'

/*
 * Marked v17's packaging needs the chatgpt plugin's webpack alias to
 * reach the ESM build (`webpack.config.mjs` aliases `marked` to
 * `lib/marked.esm.js`). The shared plugin webpack config's
 * `mainFields: ['esm2015', 'browser', 'module', 'main']` otherwise
 * prefers the `browser: ./lib/marked.umd.js` entry, which ships a
 * CJS wrapper whose harmony-import interop here yields an object with
 * no methods — the exact `markedFn.setOptions is not a function`
 * runtime error we hit. Using the `Marked` class also avoids the
 * module-shape question entirely: instance `.parse` is defined on
 * the prototype.
 */
const markedInstance = new Marked({ gfm: true, breaks: true })

// Shell-ish languages for which a "Run in terminal" button is offered.
// Anything else only gets Copy, because sending Python/JS source to a
// terminal does nothing useful.
const SHELL_LANGS = new Set([
    'bash', 'sh', 'shell', 'zsh', 'console', 'terminal', 'cmd', 'command',
    'powershell', 'ps', 'ps1', 'pwsh',
])

// eslint-disable-next-line no-control-regex
const SCHEME_NOISE = /[\x00-\x20\x7f-\x9f]/g

function escapeHtml (s: string): string {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
}

function escapeAttr (s: string): string {
    return escapeHtml(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** Only these schemes become clickable; the chat tab opens them externally. */
export function isSafeChatLinkHref (href: string | null | undefined): boolean {
    if (!href) {
        return false
    }
    // Browsers ignore control chars and whitespace inside a scheme (`java\tscript:`).
    return /^(https?:|mailto:)/.test(href.replace(SCHEME_NOISE, '').toLowerCase())
}

/*
 * The output is rendered with bypassSecurityTrustHtml in a window that has
 * Node integration, so HTML injected by the model — or by device text it
 * quotes, or a hostile endpoint — would run with full Node access. Raw HTML
 * is therefore rendered as visible text, and only safe link schemes survive.
 * Images become plain links: auto-loading a model-chosen URL can exfiltrate
 * context in its query string.
 */
markedInstance.use({
    renderer: {
        html (token) {
            return escapeHtml(token.text)
        },
        link (token) {
            if (isSafeChatLinkHref(token.href)) {
                return false
            }
            return this.parser.parseInline(token.tokens)
        },
        image (token) {
            if (!isSafeChatLinkHref(token.href)) {
                return escapeHtml(token.text)
            }
            return `<a href="${escapeAttr(token.href)}">${escapeHtml(token.text || token.href)}</a>`
        },
    },
})

/** Models write arrows and the like as LaTeX (`A $\\leftrightarrow$ B`), which nothing here draws. */
const MATH_SYMBOLS = new Map(Object.entries({
    approx: '≈', checkmark: '✓', downarrow: '↓', geq: '≥', ge: '≥', leftarrow: '←', leftrightarrow: '↔', leq: '≤', le: '≤',
    longleftrightarrow: '↔', longrightarrow: '→', neq: '≠', ne: '≠', pm: '±', rightarrow: '→', Rightarrow: '⇒', times: '×', to: '→', uparrow: '↑',
}))

markedInstance.use({
    extensions: [{
        name: 'mathSymbol',
        level: 'inline',
        start: text => text.indexOf('$\\'),
        tokenizer: text => {
            const match = /^\$\\([A-Za-z]{2,20})\$/.exec(text)
            const symbol = match && MATH_SYMBOLS.get(match[1])
            return symbol ? { type: 'mathSymbol', raw: match[0], text: symbol } : undefined
        },
        renderer: token => token.text,
    }],
})

function wrapCodeBlocks (html: string): string {
    // Open: <pre><code[class="language-xxx"]>  ->
    //   <div class="code-block-wrapper" data-lang="xxx">
    //       <div class="code-block-actions">...buttons...</div>
    //       <pre><code...>
    // Any language string must match here (e.g. `c#`), otherwise the
    // close-tag rewrite below leaves an unbalanced `</div>`.
    const opened = html.replace(
        /(<pre>)(<code(?:\s+class="language-([^"]*)")?>)/g,
        // eslint-disable-next-line @typescript-eslint/max-params
        (_m, pre, codeOpen, langAttr) => {
            // marked already HTML-escapes the language inside the class
            // attribute, so it is reused verbatim (re-escaping would double-encode).
            const lang = langAttr || 'text'
            const runnable = SHELL_LANGS.has(lang.toLowerCase())
            return (
                `<div class="code-block-wrapper" data-lang="${lang}">`
                + '<div class="code-block-actions">'
                + '<button type="button" class="code-block-btn" data-chat-action="copy" title="Copy">Copy</button>'
                + (runnable
                    ? '<button type="button" class="code-block-btn code-block-btn-run" data-chat-action="run" title="Run in selected terminal">Run</button>'
                    : '')
                + '</div>'
                + pre + codeOpen
            )
        },
    )
    // Close: </code></pre> -> </code></pre></div>
    return opened.replace(/<\/code><\/pre>/g, '</code></pre></div>')
}

/**
 * Markdown rendering for the chat tab's assistant messages.
 *
 * Output is safe to pass to bypassSecurityTrustHtml: raw HTML is escaped,
 * links are restricted to http(s)/mailto, and code is escaped by marked.
 *
 * Code blocks are wrapped in `.code-block-wrapper` with an inline action
 * toolbar (Copy / Run). The toolbar is plain HTML with
 * `data-chat-action` attributes; the chat tab component listens via a
 * single delegated click handler on `.assistant-prose`, so re-renders
 * during streaming do not require any DOM post-processing.
 */
export function renderChatMarkdown (markdown: string): string {
    if (!markdown) { return '' }
    try {
        const html = markedInstance.parse(markdown, { async: false })
        return wrapCodeBlocks(html)
    } catch {
        // Streaming partial markdown (unclosed fence) can throw mid-parse.
        // Fall back to escaped plain text; the next render swaps in the
        // formatted version once the fence closes.
        return escapeHtml(markdown)
    }
}

/**
 * The heading of a Markdown export: the local date and time, as everything
 * else in the app shows it (toISOString gave UTC, hours off from the
 * times in the replies).
 */
export function chatExportTitle (date: Date): string {
    const two = (n: number): string => String(n).padStart(2, '0')
    return `# AI Chat — ${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}

/** A configuration-change card, as the Markdown export shows it. */
export interface ExportedConfigChange {
    terminal: string
    /** Junos, EOS, IOS, NX-OS or IOS XR. */
    platform: string
    /** The card's status line: Kept, Rolled back, Waiting for your approval, … */
    status: string
    summary: string
    /** The change as a diff; empty when there is none (the lines are shown then). */
    diff: string
    lines: string[]
    checkMessages: string
    note?: string
    createdAt: number
    settledAt?: number
    settledBy?: 'user' | 'agent' | 'device'
}

const SETTLED_BY_TEXT: Record<'user' | 'agent' | 'device', string> = {
    user: 'by you',
    agent: 'by the agent',
    device: 'by the device',
}

/** Local time as HH:MM, as the rest of the export shows it. */
function clockTime (ms: number): string {
    const date = new Date(ms)
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** `text` in a code fence longer than any run of backticks inside it, so the fence can't close early. */
function fenced (text: string, language = ''): string[] {
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length))
    const fence = '`'.repeat(Math.max(3, longest + 1))
    return [`${fence}${language}`, text, fence]
}

/**
 * The "Configuration changes" part of a Markdown export: each change card,
 * oldest first, with its device, status, when it was proposed and decided,
 * and the diff (or the lines, when there is no diff). Nothing when there are
 * no cards. The changes live on cards, not in the messages, so without this
 * an export showed the agent talking about a change but not the change.
 */
export function configChangesMarkdown (changes: ExportedConfigChange[]): string[] {
    if (!changes.length) {
        return []
    }
    const lines = ['## Configuration changes', '']
    for (const change of [...changes].sort((a, b) => a.createdAt - b.createdAt)) {
        let { status } = change
        if (change.settledAt !== undefined) {
            const by = change.settledBy && !/\bby\b/.test(status) ? ` ${SETTLED_BY_TEXT[change.settledBy]}` : ''
            status = `${status}${by} at ${clockTime(change.settledAt)}`
        }
        lines.push(`### ${change.terminal}`, '', `_${status} · ${change.platform} · proposed ${clockTime(change.createdAt)}_`, '')
        if (change.summary.trim()) {
            lines.push(change.summary.trim(), '')
        }
        if (change.diff.trim()) {
            lines.push(...fenced(change.diff.replace(/\s+$/, ''), 'diff'), '')
        } else if (change.lines.length) {
            lines.push(...fenced(change.lines.join('\n')), '')
        }
        if (change.checkMessages.trim()) {
            lines.push('Check:', '', ...fenced(change.checkMessages.trim()), '')
        }
        if (change.note?.trim()) {
            lines.push(`Note: ${change.note.trim()}`, '')
        }
    }
    return lines
}
