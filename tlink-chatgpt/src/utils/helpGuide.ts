/**
 * The help assistant: questions about NexTerm answered from its user guide
 * (app/assets/help.html), with whatever model the AI Chat profile uses.
 *
 * The guide is split into its sections (h2) and subsections (h3), and a
 * question picks the best few by keyword search (BM25). Only those go to the
 * model, with the question: small local models and Tabby's 4k context can't
 * take the whole guide. When nothing matches, the model isn't asked at all,
 * and the sections listed under an answer come from the search, not from the
 * model's text, so a model that ignores the prompt can't invent them.
 */

import type { ChatProviderDeps } from '../providers/chatProvider'
import { trimEndOf } from './textEnds'

export interface GuideChunk {
    /** The h2's id, to open the guide there. */
    sectionId: string
    sectionTitle: string
    /** The h3 above this text, or '' for the section's opening text. */
    subTitle: string
    text: string
}

export interface HelpSource {
    sectionId: string
    /** The h3 to scroll to, or '' for the section's top. */
    subTitle: string
    title: string
}

export interface HelpMatch {
    chunk: GuideChunk
    score: number
}

/** About 1,500 tokens of guide text: fits Tabby's and Ollama's 4k default with the answer. */
export const HELP_EXCERPT_BUDGET = 6000
const CHUNK_LIMIT = 1500
const MAX_EXCERPTS = 5
const MAX_SOURCES = 3

const ENTITIES: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ',
    rarr: '→', larr: '←', uarr: '↑', darr: '↓', hellip: '…', bull: '•',
    times: '×', ndash: '–', mdash: '—', vellip: '⋮', middot: '·',
}

function decodeEntities (text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
        if (name.startsWith('#x') || name.startsWith('#X')) {
            return String.fromCodePoint(parseInt(name.slice(2), 16))
        }
        if (name.startsWith('#')) {
            return String.fromCodePoint(parseInt(name.slice(1), 10))
        }
        return ENTITIES[name.toLowerCase()] ?? whole
    })
}

/** HTML to readable lines: table cells joined with " | ", list items with "- ", steps with their number. */
export function htmlToText (html: string): string {
    const lists: { ordered: boolean, step: number }[] = []
    const tags = /<(\/?)([a-z][a-z0-9]*\b|!)[^<>]*>/gi
    let text = ''
    let last = 0
    let hidden = ''
    for (let match = tags.exec(html); match; match = tags.exec(html)) {
        const closes = match[1] === '/'
        const name = match[2].toLowerCase()
        if (hidden) {
            hidden = closes && name === hidden ? '' : hidden
            last = tags.lastIndex
            continue
        }
        text += html.slice(last, match.index)
        last = tags.lastIndex
        if (name === 'ol' || name === 'ul') {
            if (closes) {
                lists.pop()
            } else {
                lists.push({ ordered: name === 'ol', step: 0 })
            }
        }
        if (!closes && (name === 'script' || name === 'style')) {
            hidden = name
        } else if (!closes && name === 'li') {
            const list = lists.length ? lists[lists.length - 1] : undefined
            // The order of steps is part of the answer.
            text += list?.ordered ? `\n${++list.step}. ` : '\n- '
        } else if (closes && /^t[dh]$/.test(name)) {
            text += ' | '
        } else if (name === 'br' || closes && /^(p|li|tr|pre|div|table|ul|ol|h\d)$/.test(name)) {
            text += '\n'
        }
    }
    text += hidden ? '' : html.slice(last)
    return decodeEntities(text)
        .split('\n')
        .map(line => trimEndOf(line.replace(/[ \t]+/g, ' '), /[\s|]/).trimStart())
        .filter(Boolean)
        .join('\n')
}

function splitLong (chunk: GuideChunk): GuideChunk[] {
    if (chunk.text.length <= CHUNK_LIMIT) {
        return [chunk]
    }
    const parts: GuideChunk[] = []
    let current = ''
    for (const line of chunk.text.split('\n')) {
        if (current && current.length + line.length + 1 > CHUNK_LIMIT) {
            parts.push({ ...chunk, text: current })
            current = ''
        }
        current = current ? `${current}\n${line}` : line
    }
    if (current) {
        parts.push({ ...chunk, text: current })
    }
    return parts
}

/** The guide's sections and subsections, as text. */
export function parseGuide (html: string): GuideChunk[] {
    const start = html.indexOf('<div class="content">')
    const end = html.indexOf('<script', Math.max(start, 0))
    const content = html
        .slice(start < 0 ? 0 : start, end < 0 ? html.length : end)
        .replace(/<a[^>]*class="back-top"[^>]*>[\s\S]*?<\/a>/gi, '')
        // The list of links to the steps would match every question.
        .replace(/<div class="steps-index">[\s\S]*?<\/div>\s*<\/div>/gi, '')
    const chunks: GuideChunk[] = []
    let sectionId = ''
    let sectionTitle = ''
    let subTitle = ''
    let last = 0
    const flush = (until: number) => {
        const text = htmlToText(content.slice(last, until))
        if (sectionId && text) {
            chunks.push(...splitLong({ sectionId, sectionTitle, subTitle, text }))
        }
    }
    const headings = /<h([23])([^>]*)>([\s\S]*?)<\/h\1>/gi
    for (let match = headings.exec(content); match; match = headings.exec(content)) {
        flush(match.index)
        last = match.index + match[0].length
        const title = htmlToText(match[3])
        if (match[1] === '2') {
            sectionId = /\bid="([^"]+)"/.exec(match[2])?.[1] ?? ''
            sectionTitle = title
            subTitle = ''
        } else {
            subTitle = title
        }
    }
    flush(content.length)
    return chunks
}

const STOP_WORDS = new Set(`a about after all also am an and any are as at be been before but by can could did do does doing
for from get gets got had has have how i if in into is it its just let me might more most my need no not of on or our out
over please same should so some such than that the their them then there these they this those to too up us use using
very want was way we were what when where which while who why will with would you your nexterm app tell know show give`.split(/\s+/))

function stem (word: string): string {
    if (word.length <= 4 || /\d/.test(word)) {
        return word
    }
    return word
        .replace(/(ies)$/, 'y')
        .replace(/(ing|ed|es|s)$/, '')
        .replace(/e$/, '')
}

/** Words of a text, lower-case and roughly stemmed ("profiles" → "profil", "uploading" → "upload"). */
export function helpTerms (text: string): string[] {
    return (text.toLowerCase().match(/[a-z0-9][a-z0-9.+#-]*[a-z0-9+#]|[a-z0-9]/g) ?? [])
        .filter(word => !STOP_WORDS.has(word))
        .map(stem)
}

/** Words people ask with that the guide says differently. */
const SYNONYMS: Record<string, string> = {
    theme: 'color scheme appearance',
    dark: 'color scheme appearance',
    password: 'vault',
    passphrase: 'vault',
    bug: 'problem report',
    crash: 'problem report',
    llm: 'model',
    colleague: 'share',
    teammate: 'share',
    license: 'activate sign',
    licence: 'license activate sign',
}

/** The question's words, with the guide's words for them. */
export function helpQueryTerms (question: string): string[] {
    const terms = helpTerms(question)
    const synonyms = helpTerms(Object.entries(SYNONYMS)
        .filter(([word]) => terms.includes(stem(word)))
        .map(([, others]) => others)
        .join(' '))
    return [...new Set([...terms, ...synonyms])]
}

/**
 * The chunks that answer a question best, best first (BM25; a word in the
 * section or subsection title counts three times). Empty when no word of the
 * question is in the guide.
 */
export function searchGuide (chunks: GuideChunk[], question: string): HelpMatch[] {
    const wanted = helpQueryTerms(question)
    if (!wanted.length || !chunks.length) {
        return []
    }
    const documents = chunks.map(chunk => {
        const title = helpTerms(`${chunk.sectionTitle} ${chunk.subTitle}`)
        const terms = [...helpTerms(chunk.text), ...title, ...title, ...title]
        const counts = new Map<string, number>()
        terms.forEach(term => counts.set(term, (counts.get(term) ?? 0) + 1))
        return { counts, length: terms.length }
    })
    const average = documents.reduce((sum, doc) => sum + doc.length, 0) / documents.length
    const k1 = 1.2
    const b = 0.75
    const idf = new Map(wanted.map(term => {
        const having = documents.filter(doc => doc.counts.has(term)).length
        return [term, Math.log(1 + (documents.length - having + 0.5) / (having + 0.5))]
    }))
    return documents
        .map((doc, index) => {
            let score = 0
            for (const term of wanted) {
                const count = doc.counts.get(term) ?? 0
                if (count) {
                    score += idf.get(term)! * count * (k1 + 1) / (count + k1 * (1 - b + b * doc.length / average))
                }
            }
            return { chunk: chunks[index], score }
        })
        .filter(match => match.score > 0)
        .sort((x, y) => y.score - x.score)
}

/** The excerpts to send: the best matches, close to the best one's score, within the budget. */
export function pickHelpExcerpts (matches: HelpMatch[], budget = HELP_EXCERPT_BUDGET): HelpMatch[] {
    if (!matches.length) {
        return []
    }
    const floor = matches[0].score * 0.5
    const picked: HelpMatch[] = []
    let used = 0
    for (const match of matches) {
        if (picked.length >= MAX_EXCERPTS || match.score < floor) {
            break
        }
        const size = match.chunk.text.length + 80
        if (picked.length && used + size > budget) {
            continue
        }
        picked.push(match)
        used += size
    }
    return picked
}

export function chunkTitle (chunk: GuideChunk): string {
    return chunk.subTitle ? `${chunk.sectionTitle} › ${chunk.subTitle}` : chunk.sectionTitle
}

/**
 * The sections to list under the answer: the strong matches among those
 * sent, best first, one per section (they open the same page), at most three.
 */
export function helpSources (picked: HelpMatch[]): HelpSource[] {
    const floor = (picked[0]?.score ?? 0) * 0.8
    const seen = new Set<string>()
    const sources: HelpSource[] = []
    for (const { chunk, score } of picked) {
        if (sources.length >= MAX_SOURCES || score < floor) {
            break
        }
        if (!seen.has(chunk.sectionId)) {
            seen.add(chunk.sectionId)
            sources.push({ sectionId: chunk.sectionId, subTitle: chunk.subTitle, title: chunkTitle(chunk) })
        }
    }
    return sources
}

/** What the model must say when the guide parts don't answer the question. */
const NOT_COVERED_SENTENCE = 'The user guide doesn\'t cover that.'

/**
 * Guide parts first, short rules after: small models follow the last thing
 * they read. The fallback is a plain sentence with no menu path in it, since a
 * small model copied the path as its answer; the app adds where to go next
 * (see helpAnswerText).
 */
export function helpSystemPrompt (excerpts: GuideChunk[]): string {
    const quoted = excerpts.map(chunk => `## ${chunkTitle(chunk)}\n${chunk.text}`).join('\n\n')
    return [
        'You are the help assistant of NexTerm, a terminal app for network and DevOps engineers. Below are parts of the NexTerm user guide.',
        '',
        quoted,
        '',
        'Answer the user\'s question about NexTerm from the guide parts above:',
        '- Give the steps or facts they contain, briefly. Write the names of buttons, settings and menus exactly as the guide does.',
        '- Use only the guide parts. Never invent settings, menus, buttons or shortcuts.',
        `- If they don't answer the question, reply only: ${NOT_COVERED_SENTENCE}`,
        '- Don\'t mention "guide parts"; the sections are listed under your answer.',
    ].join('\n')
}

const REPORT_POINTER = 'Open the whole guide with **Help & User Guide** (the **?** in the left dock), or ask the NexTerm team with **Report a problem** (Settings → Application → Report a problem).'

/** The reply when the guide has nothing on the question: the model isn't asked. */
export const HELP_NOT_COVERED = `The user guide doesn't seem to cover that. Try other words. ${REPORT_POINTER}`

function saysNotCovered (text: string): boolean {
    return /\b(doesn['’]?t|does not|do not|don['’]?t)\s+(seem to\s+)?cover\b|\bnot covered\b/i.test(text)
}

/** The model's answer, with where to go next when it says the guide doesn't cover the question. */
export function helpAnswerText (answer: string): string {
    const text = answer.trim()
    if (saysNotCovered(text) && !/Report a problem/i.test(text)) {
        return `${text}\n\n${REPORT_POINTER}`
    }
    return text
}

/** The links to show under an answer: none when the answer is only "the guide doesn't cover that". */
export function helpAnswerSources (answer: string, sources: HelpSource[]): HelpSource[] {
    const text = answer.trim()
    return text.length <= 160 && saysNotCovered(text) ? [] : sources
}

export const HELP_USAGE = 'Ask a question about NexTerm after **/help**, for example: `/help how do I open a serial connection?` The answer comes from the user guide, through this profile\'s model.'

/** The question after `/help`: null when the text isn't a /help command, '' when it has no question. */
export function parseHelpCommand (prompt: string): string | null {
    const match = /^\s*\/help(?:\s+|$)([\s\S]*)$/i.exec(prompt)
    return match ? match[1].trim() : null
}

/**
 * The chat's provider callbacks, but sending only the help prompt and the
 * question: no conversation, no terminal context, no agent intent. The
 * question goes through the profile's redactor like any message.
 */
export function helpProviderDeps (base: ChatProviderDeps, system: string, question: string): ChatProviderDeps {
    return {
        ...base,
        buildEffectiveSystemPrompt: () => system,
        buildOpenAiMessages: (_systemPrompt, redactor) => [
            { role: 'system', content: system },
            { role: 'user', content: redactor ? redactor(question) : question },
        ],
        buildGeminiContents: redactor => [{ role: 'user', parts: [{ text: redactor ? redactor(question) : question }] }],
        // Anthropic's client redacts these itself.
        getConversationHistory: () => [{ role: 'user', content: question }],
        getAgentIntent: () => 'auto',
    }
}
