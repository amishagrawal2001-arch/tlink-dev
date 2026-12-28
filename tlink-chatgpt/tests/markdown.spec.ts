import { chatExportTitle, configChangesMarkdown, ExportedConfigChange, isSafeChatLinkHref, renderChatMarkdown } from '../src/utils/markdown.utils'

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

describe('configChangesMarkdown', () => {
    const at = (h: number, m: number): number => new Date(2026, 11, 16, h, m).getTime()
    const change = (overrides: Partial<ExportedConfigChange> = {}): ExportedConfigChange => ({
        terminal: 'sw-fake-01',
        platform: 'Junos',
        status: 'Kept',
        summary: 'Describe et-0/0/1.',
        diff: '[edit interfaces et-0/0/1]\n+   description uplink;',
        lines: ['set interfaces et-0/0/1 description uplink'],
        checkMessages: '',
        createdAt: at(14, 3),
        ...overrides,
    })

    test('nothing when there are no cards', () => {
        expect(configChangesMarkdown([])).toEqual([])
    })

    test('a kept change: device, who kept it and when, platform, summary and the diff', () => {
        const text = configChangesMarkdown([change({ settledAt: at(14, 5), settledBy: 'user' })]).join('\n')
        expect(text).toContain('## Configuration changes')
        expect(text).toContain('### sw-fake-01')
        expect(text).toContain('_Kept by you at 14:05 · Junos · proposed 14:03_')
        expect(text).toContain('Describe et-0/0/1.')
        expect(text).toContain('```diff\n[edit interfaces et-0/0/1]\n+   description uplink;\n```')
    })

    test('the device\'s own rollback is not said twice', () => {
        const text = configChangesMarkdown([change({ status: 'Rolled back by the device', settledAt: at(14, 13), settledBy: 'device' })]).join('\n')
        expect(text).toContain('_Rolled back by the device at 14:13 · Junos · proposed 14:03_')
    })

    test('an open change shows its status and no decision time', () => {
        const text = configChangesMarkdown([change({ status: 'Waiting for your approval' })]).join('\n')
        expect(text).toContain('_Waiting for your approval · Junos · proposed 14:03_')
    })

    test('without a diff the lines are shown; check output and the note follow', () => {
        const text = configChangesMarkdown([change({
            platform: 'IOS', diff: '', lines: ['interface Gi1/0/1', ' description uplink'],
            checkMessages: '% Invalid input detected', note: 'The device refused the change.', status: 'Not committed',
        })]).join('\n')
        expect(text).toContain('```\ninterface Gi1/0/1\n description uplink\n```')
        expect(text).not.toContain('```diff')
        expect(text).toContain('Check:\n\n```\n% Invalid input detected\n```')
        expect(text).toContain('Note: The device refused the change.')
    })

    test('oldest change first, whatever order the cards are in', () => {
        const text = configChangesMarkdown([
            change({ terminal: 'sw-fake-02', createdAt: at(15, 0) }),
            change({ terminal: 'sw-fake-01', createdAt: at(14, 0) }),
        ]).join('\n')
        expect(text.indexOf('### sw-fake-01')).toBeLessThan(text.indexOf('### sw-fake-02'))
    })

    test('backticks in the configuration can\'t close the code fence early', () => {
        const text = configChangesMarkdown([change({ diff: '+ set system login message "```"' })]).join('\n')
        expect(text).toContain('````diff\n+ set system login message "```"\n````')
    })
})

describe('symbols written as LaTeX', () => {
    test('arrows and signs are shown as such', () => {
        expect(renderChatMarkdown('`et-0/0/2:0` $\\leftrightarrow$ `et-0/0/6:0`, 4 $\\times$ 100G, $\\to$ up')).toContain('</code> ↔ <code>')
        expect(renderChatMarkdown('4 $\\times$ 100G $\\rightarrow$ up')).toContain('4 × 100G → up')
    })

    test('code, prices and other LaTeX stay as they are', () => {
        expect(renderChatMarkdown('`$\\times$`')).toContain('<code>$\\times$</code>')
        expect(renderChatMarkdown('from $5 to $10')).toContain('from $5 to $10')
        expect(renderChatMarkdown('$\\constructor$ $\\frac{1}{2}$')).toContain('$\\constructor$ $\\frac{1}{2}$')
    })
})
