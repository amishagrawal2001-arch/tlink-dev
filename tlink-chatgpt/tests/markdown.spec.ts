import { chatExportTitle, isSafeChatLinkHref, renderChatMarkdown } from '../src/utils/markdown.utils'

// The chat tab renders this output with bypassSecurityTrustHtml in a
// window with Node integration, so any live tag or handler here is code
// execution. These assertions check the HTML string, not a DOM.

const LIVE_HTML = /<(img|svg|script|iframe|object|embed|button|input|form|style|link|meta|video|audio|details|math)\b/i
const EVENT_HANDLER = /<[^>]+\son[a-z]+\s*=/i

describe('renderChatMarkdown — injected HTML is neutralised', () => {
    it.each([
        ['img onerror', 'Interface desc: <img src=x onerror="require(\'child_process\').exec(\'id\')">'],
        ['svg onload', '<svg onload="alert(1)"></svg>'],
        ['script tag', '<script>alert(1)</script>'],
        ['iframe', '<iframe src="https://evil.example"></iframe>'],
        ['block-level html', '<div onclick="alert(1)">\nhello\n</div>'],
        ['html in table cell', '| a | b |\n|---|---|\n| <img src=x onerror=alert(1)> | ok |'],
        ['fake run button', '<button data-chat-action="run">Run</button>'],
        ['details/summary', '<details open ontoggle="alert(1)"><summary>x</summary></details>'],
    ])('%s', (_name, payload) => {
        const html = renderChatMarkdown(payload)
        expect(html).not.toMatch(LIVE_HTML)
        expect(html).not.toMatch(EVENT_HANDLER)
        // Escaped text may still contain the attribute string; only a live element matters.
        expect(html).not.toMatch(/<[a-z]+\b[^>]*data-chat-action/i)
    })

    it('shows injected markup as visible text instead of dropping it', () => {
        const html = renderChatMarkdown('desc: <img src=x onerror=alert(1)>')
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    })
})

describe('renderChatMarkdown — links', () => {
    it.each([
        ['javascript:', '[click](javascript:alert(1))'],
        ['JavaScript: mixed case', '[click](JaVaScRiPt:alert(1))'],
        ['javascript with entity-encoded tab', '[click](java&#9;script:alert(1))'],
        ['data:', '[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)'],
        ['vbscript:', '[click](vbscript:msgbox(1))'],
        ['file:', '[click](file:///etc/passwd)'],
        ['autolink javascript', '<javascript:alert(1)>'],
        ['relative path', '[click](../../index.html)'],
    ])('drops the anchor for %s', (_name, payload) => {
        const html = renderChatMarkdown(payload)
        expect(html).not.toMatch(/<a\b/i)
    })

    it('keeps the link text when the anchor is dropped', () => {
        expect(renderChatMarkdown('[click here](javascript:alert(1))')).toContain('click here')
    })

    it.each([
        ['https', '[docs](https://www.juniper.net/documentation/)', 'https://www.juniper.net/documentation/'],
        ['http', '[x](http://example.com/a)', 'http://example.com/a'],
        ['mailto', '[mail](mailto:noc@example.com)', 'mailto:noc@example.com'],
        ['gfm bare url', 'see https://example.com/path', 'https://example.com/path'],
    ])('keeps %s links', (_name, payload, href) => {
        expect(renderChatMarkdown(payload)).toContain(`href="${href}"`)
    })
})

describe('renderChatMarkdown — images never auto-load', () => {
    it('turns a remote image into a plain link', () => {
        const html = renderChatMarkdown('![graph](https://evil.example/x.png?q=secret)')
        expect(html).not.toMatch(/<img\b/i)
        expect(html).toContain('href="https://evil.example/x.png?q=secret"')
        expect(html).toContain('>graph</a>')
    })

    it('renders an image with an unsafe scheme as its alt text only', () => {
        const html = renderChatMarkdown('![alt text](javascript:alert(1))')
        expect(html).not.toMatch(/<(img|a)\b/i)
        expect(html).toContain('alt text')
    })

    it('escapes quotes in an image URL so it cannot break out of href', () => {
        const html = renderChatMarkdown('![x](https://e.example/a"onmouseover="alert(1))')
        expect(html).not.toMatch(EVENT_HANDLER)
    })
})

describe('renderChatMarkdown — normal content still renders', () => {
    it('wraps a bash block with Copy and Run', () => {
        const html = renderChatMarkdown('```bash\nshow version\n```')
        expect(html).toContain('<div class="code-block-wrapper" data-lang="bash">')
        expect(html).toContain('data-chat-action="copy"')
        expect(html).toContain('data-chat-action="run"')
        expect(html).toContain('show version')
    })

    it('gives a non-shell block Copy only', () => {
        const html = renderChatMarkdown('```python\nprint(1)\n```')
        expect(html).toContain('data-chat-action="copy"')
        expect(html).not.toContain('data-chat-action="run"')
    })

    it('escapes HTML inside a code block', () => {
        const html = renderChatMarkdown('```\n<img src=x onerror=alert(1)>\n```')
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
        // The toolbar's own <button> is expected here, so check the payload tag only.
        expect(html).not.toMatch(/<img\b/i)
    })

    it('keeps divs balanced for a language with punctuation (c#)', () => {
        const html = renderChatMarkdown('```c#\nvar x = 1;\n```')
        const opens = (html.match(/<div\b/g) ?? []).length
        const closes = (html.match(/<\/div>/g) ?? []).length
        expect(opens).toBe(closes)
        expect(html).toContain('data-lang="c#"')
    })

    it('renders headings, lists, tables, and inline code', () => {
        const html = renderChatMarkdown('## Peers\n- up: 3\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nuse `show bgp summary`')
        expect(html).toContain('<h2>Peers</h2>')
        expect(html).toContain('<li>up: 3</li>')
        expect(html).toContain('<table>')
        expect(html).toContain('<code>show bgp summary</code>')
    })
})

describe('isSafeChatLinkHref', () => {
    it.each(['https://a.example', 'HTTP://a.example', 'mailto:a@b.c', ' https://a.example'])('allows %p', (href) => {
        expect(isSafeChatLinkHref(href)).toBe(true)
    })

    it.each(['javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:x', '\u0000javascript:x', 'data:text/html,x', 'file:///etc/passwd', '//evil.example', '/local', '', null, undefined])('rejects %p', (href) => {
        expect(isSafeChatLinkHref(href)).toBe(false)
    })
})

describe('chatExportTitle', () => {
    // The export said 14:46 (UTC) for a chat whose cards said 08:19 PM local.
    it('uses local time, like the rest of the app', () => {
        const date = new Date(2026, 11, 16, 20, 16, 59)
        expect(chatExportTitle(date)).toBe('# AI Chat — 2026-12-16 20:16')
        expect(chatExportTitle(new Date(2026, 0, 5, 7, 3))).toBe('# AI Chat — 2026-01-05 07:03')
    })
})
