import { readFileSync } from 'fs'
import * as path from 'path'
import { createAnthropicProvider } from '../src/providers/anthropic'
import { createGeminiProvider } from '../src/providers/gemini'
import { createOpenAiProvider } from '../src/providers/openai'
import { createTabbyProvider } from '../src/providers/tabby'
import { createStubDeps, settings } from './helpers/providerDeps'
import {
    chunkTitle,
    GuideChunk,
    HELP_EXCERPT_BUDGET,
    helpAnswerSources,
    helpAnswerText,
    helpProviderDeps,
    helpQueryTerms,
    helpSources,
    helpSystemPrompt,
    htmlToText,
    parseGuide,
    parseHelpCommand,
    pickHelpExcerpts,
    searchGuide,
} from '../src/utils/helpGuide'

const SAMPLE = `<html><body>
<nav class="sidebar"><h3>User Guide</h3><a href="#ssh">SSH</a></nav>
<div class="content">
<h1>Guide</h1>
<p class="subtitle">Intro</p>
<h2 id="ssh">SSH</h2>
<div class="section">
<p>Open an SSH connection with <kbd>+</kbd> &rarr; <b>SSH</b>.</p>
<h3>Keys &amp; agents</h3>
<table><tr><th>Setting</th><th>What it does</th></tr><tr><td><b>Private key</b></td><td>A key file&hellip;</td></tr></table>
<ul><li>One</li><li>Two</li></ul>
</div>
<a href="#" class="back-top">&uarr; Back to top</a>
<h2 id="serial">Serial</h2>
<p>Pick the port and baud rate.</p>
</div>
<script>var notText = 1</script>
</body></html>`

describe('reading the guide', () => {
    test('sections and subsections, with their ids', () => {
        const chunks = parseGuide(SAMPLE)
        expect(chunks.map(c => [c.sectionId, chunkTitle(c)])).toEqual([
            ['ssh', 'SSH'],
            ['ssh', 'SSH › Keys & agents'],
            ['serial', 'Serial'],
        ])
        expect(chunks[0].text).toBe('Open an SSH connection with + → SSH.')
        expect(chunks[1].text).toBe('Setting | What it does\nPrivate key | A key file…\n- One\n- Two')
        expect(chunks.map(c => c.text).join(' ')).not.toMatch(/Back to top|notText|Intro|User Guide/)
    })

    test('entities and tags become text', () => {
        expect(htmlToText('<p>a &amp; b &#9888; &#x41; &nbsp;c</p><p>d</p>')).toBe('a & b ⚠ A c\nd')
    })

    test('steps keep their numbers, lists inside and after them their dashes', () => {
        expect(htmlToText('<ol><li>Open it</li><li>Pick:<ul><li>this</li><li>that</li></ul></li><li>Save</li></ol><ul><li>Note</li></ul><ol><li>Again</li></ol>'))
            .toBe('1. Open it\n2. Pick:\n- this\n- that\n3. Save\n- Note\n1. Again')
    })

    test('the list of links to the steps is left out', () => {
        const index = '<div class="steps-index"><h2 id="steps">Step by Step</h2><div class="section"><table><tr><td>Everything</td></tr></table></div></div>'
        const chunks = parseGuide(SAMPLE.replace('<h2 id="ssh">', `${index}\n<h2 id="ssh">`))
        expect(chunks.map(c => c.sectionId)).toEqual(['ssh', 'ssh', 'serial'])
    })

    test('a long section is cut at line ends', () => {
        const rows = Array.from({ length: 80 }, (_, i) => `<tr><td>Row ${i}</td><td>${'x'.repeat(30)}</td></tr>`).join('')
        const chunks = parseGuide(`<div class="content"><h2 id="big">Big</h2><table>${rows}</table></div>`)
        expect(chunks.length).toBeGreaterThan(1)
        chunks.forEach(chunk => {
            expect(chunk.text.length).toBeLessThanOrEqual(1500)
            expect(chunk.sectionId).toBe('big')
        })
        expect(chunks.map(c => c.text).join('\n').split('\n')).toHaveLength(80)
    })
})

describe('/help', () => {
    test('the question after /help', () => {
        expect(parseHelpCommand('/help how do I split a pane?')).toBe('how do I split a pane?')
        expect(parseHelpCommand('  /HELP   serial ports ')).toBe('serial ports')
        expect(parseHelpCommand('/help')).toBe('')
        expect(parseHelpCommand('/help\nmulti\nline')).toBe('multi\nline')
        expect(parseHelpCommand('/helpme')).toBeNull()
        expect(parseHelpCommand('show help')).toBeNull()
        expect(parseHelpCommand('help me')).toBeNull()
    })
})

describe('searching', () => {
    const chunks = parseGuide(SAMPLE)

    test('nothing for a question the guide has no words for', () => {
        expect(searchGuide(chunks, 'what is the weather today?')).toEqual([])
        expect(searchGuide(chunks, 'how do I?')).toEqual([])
    })

    test('title words count more', () => {
        const matches = searchGuide(chunks, 'serial')
        expect(matches[0].chunk.sectionId).toBe('serial')
    })

    test('synonyms the guide says differently', () => {
        expect(helpQueryTerms('change the theme')).toEqual(expect.arrayContaining(['chang', 'them', 'color', 'schem', 'appearanc']))
        expect(helpQueryTerms('my passwords')).toContain('vault')
    })

    test('excerpts: close to the best, at most five, within the budget', () => {
        const chunk = (text: string): GuideChunk => ({ sectionId: 's', sectionTitle: 'S', subTitle: text.slice(0, 3), text })
        const matches = [10, 9, 8, 7, 6, 5, 4, 3].map((score, i) => ({ chunk: chunk(`chunk ${i} ${'y'.repeat(1000)}`), score }))
        const picked = pickHelpExcerpts(matches)
        expect(picked.length).toBe(5)
        expect(picked.reduce((sum, m) => sum + m.chunk.text.length, 0)).toBeLessThanOrEqual(HELP_EXCERPT_BUDGET)
        expect(pickHelpExcerpts([{ chunk: chunk('a'), score: 10 }, { chunk: chunk('b'), score: 2 }])).toHaveLength(1)
        expect(pickHelpExcerpts([])).toEqual([])
    })

    test('links: strong matches only, one per section, at most three', () => {
        const chunk = (sectionId: string, subTitle: string): GuideChunk => ({ sectionId, sectionTitle: sectionId.toUpperCase(), subTitle, text: 'x' })
        expect(helpSources([
            { chunk: chunk('ssh', 'Keys'), score: 10 },
            { chunk: chunk('ssh', ''), score: 9 },
            { chunk: chunk('serial', ''), score: 8 },
            { chunk: chunk('rdp', 'Options'), score: 8 },
            { chunk: chunk('sftp', ''), score: 8 },
            { chunk: chunk('tabs', ''), score: 7.9 },
        ])).toEqual([
            { sectionId: 'ssh', subTitle: 'Keys', title: 'SSH › Keys' },
            { sectionId: 'serial', subTitle: '', title: 'SERIAL' },
            { sectionId: 'rdp', subTitle: 'Options', title: 'RDP › Options' },
        ])
        expect(helpSources([{ chunk: chunk('ssh', ''), score: 10 }, { chunk: chunk('serial', ''), score: 7.9 }])).toHaveLength(1)
        expect(helpSources([])).toEqual([])
    })

    test('the prompt holds the excerpts and the rules', () => {
        const prompt = helpSystemPrompt(chunks)
        expect(prompt).toContain('## SSH › Keys & agents\nSetting | What it does')
        expect(prompt).toMatch(/Use only the guide parts/)
        expect(prompt).toMatch(/Never invent settings/)
        // The guide parts come before the rules, and the fallback has no menu path a model could copy.
        expect(prompt.indexOf('## Serial')).toBeLessThan(prompt.indexOf('Answer the user'))
        expect(prompt).toContain('reply only: The user guide doesn\'t cover that.')
        expect(prompt).not.toMatch(/Settings →/)
    })

    test('an answer that says the guide doesn\'t cover it gets the pointer from the app', () => {
        expect(helpAnswerText('The user guide doesn\'t cover that.')).toMatch(/^The user guide doesn't cover that\.\n\nOpen the whole guide .*Report a problem/s)
        expect(helpAnswerText('Sorry, the guide does not cover exporting themes.')).toMatch(/Report a problem/)
        expect(helpAnswerText('  Click **New** → **Serial connection**.  ')).toBe('Click **New** → **Serial connection**.')
        const already = 'Not covered here; use Report a problem.'
        expect(helpAnswerText(already)).toBe(already)
    })

    test('no links under an answer that is only "the guide doesn\'t cover that"', () => {
        const sources = [{ sectionId: 'rdp', subTitle: '', title: 'RDP' }]
        expect(helpAnswerSources('The user guide doesn\'t cover that.', sources)).toEqual([])
        expect(helpAnswerSources('Click **New** → **RDP**.', sources)).toBe(sources)
        const partly = `The guide doesn't cover mosh, but for SSH: ${'open a profile and connect. '.repeat(6)}`
        expect(helpAnswerSources(partly, sources)).toBe(sources)
    })
})

describe('the real user guide', () => {
    const guide = parseGuide(readFileSync(path.join(__dirname, '../../app/assets/help.html'), 'utf8'))
    const top = (question: string) => searchGuide(guide, question).slice(0, 3).map(m => m.chunk.sectionId)
    const links = (question: string) => helpSources(pickHelpExcerpts(searchGuide(guide, question))).map(source => source.title)

    test('is read into many sections', () => {
        expect(new Set(guide.map(c => c.sectionId)).size).toBeGreaterThan(10)
        expect(guide.every(c => c.text.length <= 1500)).toBe(true)
    })

    test.each([
        ['how do I open a serial connection?', 'serial'],
        ['how to upload my own trained model', 'own-model'],
        ['how do I report a bug', 'report'],
        ['split the terminal pane', 'tabs'],
        ['share my session with a colleague', 'sharing'],
        ['license activation code', 'license'],
        ['sftp file transfer', 'sftp'],
        ['self hosted ai token', 'tabby'],
        ['change the color theme', 'terminal'],
        ['can the AI change router configuration', 'agent'],
        ['how do I update NexTerm to the new version', 'updates'],
        ['why does macOS ask for my keychain password after an update', 'updates'],
        ['find what is wrong on my switches', 'agent'],
        ['how do I set up telemetry', 'telemetry-setup'],
        ['what do I configure on a juniper switch for gnmi', 'telemetry-setup'],
        ['arista gnmi configuration', 'telemetry-setup'],
        ['how do I add an alert to a dashboard', 'telemetry-setup'],
        ['read a switch over snmp', 'telemetry-setup'],
        ['telemetry without a login', 'telemetry-setup'],
        ['what does a dashboard show', 'telemetry'],
    ])('%s → %s', (question, section) => {
        expect(top(question)).toContain(section)
    })

    test('the links under an answer', () => {
        expect(links('how do I open a serial connection?')[0]).toBe('Serial › Create a profile')
        expect(links('how do I report a bug')).toEqual(['Report a Problem'])
        expect(links('where do I enter my license key?')).toEqual(['License › Activate your license'])
        expect(links('how do I activate a computer without internet?')[0]).toBe('License › Activate without internet')
        expect(links('how do I use my license on another computer?')).toContain('License › Move your license to another computer')
        expect(links('what does the Agent switch do?')).toEqual(['AI Chat agent mode'])
        expect(links('how do I split the terminal?')).toEqual(['Getting Started › Bottom bar', 'Tabs and Panes'])
    })

    // What the films show, asked the way people ask: the first link is the steps for it.
    test.each([
        ['how do I save a connection', 'Getting Started › Save a connection'],
        ['how do I create an ssh connection', 'SSH › Create a connection'],
        ['how do I split a tab', 'Tabs and Panes › Split a tab'],
        ['color a tab', 'Tabs and Panes › Color, rename or duplicate a tab'],
        ['send a command to several devices', 'Tabs and Panes › Send one command to several devices'],
        ['keep a log of a session', 'SSH › Keep a log of a session'],
        ['forward a port', 'SSH › Port forwarding'],
        ['how do I download a file from a switch', 'SFTP › Download and upload files'],
        ['let the ai check my devices', 'AI Chat agent mode › Let the AI check your devices'],
        ['how do I send an api request', 'API Client › Send a request'],
        ['sign in to an api with a token', 'API Client › Sign in and reuse the token'],
        ['test the response of an api', 'API Client › Test the response'],
        ['import a postman collection', 'API Client › Import, or copy as code'],
        ['websocket live events', 'API Client › Watch live events'],
        ['install the self hosted ai server', 'Self-hosted AI › Install and start the server'],
        ['invite a colleague to my ai server', 'Self-hosted AI › Invite someone'],
        ['install the ai server on a remote linux server', 'Self-hosted AI › Install on a remote server'],
        ['how do I share a terminal session', 'Session Sharing › Share session (one tab)'],
        ['open a shared session link', 'Session Sharing › Open shared session link'],
        ['stop sharing', 'Session Sharing › Stop sharing'],
        ['connect to a vnc server', 'VNC and Screen Sharing › See another computer\'s screen (connect to a VNC server)'],
        ['see the screen of another computer', 'VNC and Screen Sharing › See another computer\'s screen (connect to a VNC server)'],
        ['vnc through ssh', 'VNC and Screen Sharing › Connect through SSH'],
        ['share my screen', 'VNC and Screen Sharing › Share this computer\'s screen'],
        ['macos screen recording permission', 'VNC and Screen Sharing › On a Mac: allow it in System Settings'],
        ['give a device its own colors', 'Terminal Settings › Give a device its own colors'],
        ['highlight a word in the output', 'Output Highlighting › Highlight a word'],
        ['bookmark a command', 'Getting Started › Bookmark a command'],
        ['save the open tabs as a workspace', 'Workspaces, Vault and Backups › Save the open tabs as a workspace'],
        ['keep passwords in the vault', 'Workspaces, Vault and Backups › Keep passwords in the Vault'],
        ['restore a backup', 'Workspaces, Vault and Backups › Back up and restore'],
        ['change a keyboard shortcut', 'Keyboard Shortcuts › Change a keyboard shortcut'],
        ['install a plugin', 'Workspaces, Vault and Backups › Add a plugin'],
    ])('%s → %s', (question, title) => {
        expect(links(question)[0]).toBe(title)
    })

    test('an unrelated question finds nothing', () => {
        expect(searchGuide(guide, 'what is the weather today?')).toEqual([])
    })
})

describe('what a help question sends', () => {
    const system = 'HELP PROMPT with the guide'
    const question = 'how do I reach 192.0.2.7?'
    const history = [
        { role: 'user', content: 'show bgp on core-1' },
        { role: 'assistant', content: 'here is the bgp summary' },
        { role: 'user', content: 'how do I reach 192.0.2.7?' },
    ]
    const redact = (text: string) => text.replace(/192\.0\.2\.\d+/g, '[ip]')

    test('OpenAI-shape and Ollama: the help prompt and the question only', async () => {
        for (const provider of ['openai', 'ollama'] as const) {
            const stub = createStubDeps({ history, agentIntent: 'troubleshoot' })
            stub.setFetchPayloadResult('answer')
            stub.setRedactor(redact)
            await createOpenAiProvider(helpProviderDeps(stub.deps, system, question)).complete(settings({ provider, systemPrompt: 'device prompt' }))
            const body = JSON.parse(stub.calls[0].init.body as string)
            expect(JSON.stringify(body.messages)).toBe(JSON.stringify([
                { role: 'system', content: system },
                { role: 'user', content: 'how do I reach [ip]?' },
            ]))
            expect(body).not.toHaveProperty('tools')
            expect(body).not.toHaveProperty('intent')
        }
    })

    test('tlink-agentic gets no agent intent', async () => {
        const stub = createStubDeps({ history, agentIntent: 'troubleshoot' })
        stub.setFetchPayloadResult('answer')
        await createOpenAiProvider(helpProviderDeps(stub.deps, system, question)).complete(settings({ provider: 'tlink-agentic' }))
        expect(JSON.parse(stub.calls[0].init.body as string)).not.toHaveProperty('intent')
    })

    test('Anthropic', async () => {
        const stub = createStubDeps({ history })
        stub.setFetchPayloadResult('answer')
        stub.setRedactor(redact)
        await createAnthropicProvider(helpProviderDeps(stub.deps, system, question)).complete(settings({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' }))
        const body = JSON.parse(stub.calls[0].init.body as string)
        expect(body.system).toBe(system)
        expect(body.messages).toEqual([{ role: 'user', content: 'how do I reach [ip]?' }])
    })

    test('Gemini', async () => {
        const stub = createStubDeps({ history })
        stub.setFetchPayloadResult('{"candidates":[{"content":{"parts":[{"text":"answer"}]}}]}')
        await createGeminiProvider(helpProviderDeps(stub.deps, system, question)).complete(settings({ provider: 'gemini', baseUrl: 'https://example.test/v1beta' }))
        const body = JSON.parse(stub.calls[0].init.body as string)
        expect(body.systemInstruction).toEqual({ parts: [{ text: system }] })
        expect(body.contents).toEqual([{ role: 'user', parts: [{ text: question }] }])
    })

    test('Self-hosted AI', async () => {
        const stub = createStubDeps({ history })
        stub.setFetchPayloadResult('answer')
        await createTabbyProvider(helpProviderDeps(stub.deps, system, question)).complete(settings({ provider: 'tabby', baseUrl: 'http://127.0.0.1:8080' }))
        const body = JSON.parse(stub.calls[0].init.body as string)
        expect(body.messages).toEqual([{ role: 'system', content: system }, { role: 'user', content: question }])
        expect(body).not.toHaveProperty('tools')
    })
})
