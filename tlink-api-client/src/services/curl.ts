import { APIClientOptions, FormDataField, HttpMethod, RequestHeader, TLSConfig } from '../api/interfaces'
import { joinProxy } from './proxy'
import { decodeFormBody, defaultContentType, sendsBody, textBody, withQueryParam } from './requestBody'

/**
 * cURL import / export utilities.
 *
 * Parsing real-world cURL is a long tail of edge cases — line
 * continuations, the shell's three kinds of quotes, `-d` vs `--data-raw`,
 * `--data-urlencode`, `@filename` for body, etc. We handle the common
 * cases that DevTools' "Copy as cURL" and Postman emit, since those
 * are what users will most often paste in. Failures fall back to a
 * useful error message rather than silent garbage.
 */

const KNOWN_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']

const FORM_TYPE = 'application/x-www-form-urlencoded'

/** The short options the importer reads, as their long names. */
const LONG_NAMES: Record<string, string> = {
    A: 'user-agent', b: 'cookie', d: 'data', e: 'referer', E: 'cert', F: 'form', G: 'get', H: 'header',
    I: 'head', k: 'insecure', m: 'max-time', u: 'user', x: 'proxy', X: 'request',
}

/** Short options followed by a value. Every other one is a switch. */
const SHORT_WITH_VALUE = 'AbcCdDeEFHKmoPQrtTuUwxXyYz'

/** The same for long options: what the importer reads, then what it skips. */
const LONG_WITH_VALUE = new Set([
    'aws-sigv4', 'cacert', 'cert', 'cookie', 'data', 'data-ascii', 'data-binary', 'data-raw', 'data-urlencode',
    'form', 'form-string', 'header', 'json', 'key', 'max-time', 'oauth2-bearer', 'proxy', 'referer', 'request',
    'url', 'user', 'user-agent',
    'capath', 'cert-type', 'ciphers', 'config', 'connect-timeout', 'connect-to', 'continue-at', 'cookie-jar',
    'curves', 'dns-servers', 'doh-url', 'dump-header', 'interface', 'key-type', 'limit-rate', 'local-port',
    'max-filesize', 'max-redirs', 'noproxy', 'output', 'output-dir', 'pass', 'pinnedpubkey', 'preproxy', 'proto',
    'proto-default', 'proto-redir', 'proxy-header', 'proxy-user', 'quote', 'range', 'rate', 'request-target',
    'resolve', 'retry', 'retry-delay', 'retry-max-time', 'socks4', 'socks4a', 'socks5', 'socks5-hostname',
    'speed-limit', 'speed-time', 'stderr', 'time-cond', 'tls-max', 'tls13-ciphers', 'trace', 'trace-ascii',
    'unix-socket', 'upload-file', 'url-query', 'write-out',
])

// ---- Helpers (declared first so the parser doesn't trip on
//      no-use-before-define when they're referenced below) -------------

/** Single-quote a string for the shell; an apostrophe goes between two quoted parts. */
function shellQuote (s: string): string {
    return `'${s.replace(/'/g, '\'\\\'\'')}'`
}

function b64 (s: string): string {
    if (typeof btoa === 'function') {
        return btoa(s)
    }
    return Buffer.from(s, 'utf8').toString('base64')
}

/** What `$'…'` stands for in the shell; Chrome copies bodies with a `'` or `!` in them that way. */
function decodeAnsiC (s: string): string {
    const single: Record<string, string> = { n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' }
    // Bytes in a row are one UTF-8 text.
    return s.replace(/(?:\\x[0-9a-fA-F]{1,2})+|\\u[0-9a-fA-F]{1,4}|\\[0-7]{1,3}|\\[\s\S]/g, escape => {
        if (/^\\x[0-9a-f]/i.test(escape)) {
            return Buffer.from(escape.split('\\x').slice(1).map(b => parseInt(b, 16))).toString('utf8')
        }
        if (/^\\u[0-9a-f]/i.test(escape)) {
            return String.fromCharCode(parseInt(escape.slice(2), 16))
        }
        const rest = escape.slice(1)
        return /^[0-7]/.test(rest) ? String.fromCharCode(parseInt(rest, 8)) : single[rest] ?? rest
    })
}

/** The words of a shell command: quotes and line continuations resolved, up to a pipe or redirect. */
function tokenize (input: string): string[] {
    const text = input.replace(/^\uFEFF/, '').trim().replace(/^\$\s+/, '')
    // One piece of a word: '…', $'…', "…", an escaped character, or plain text.
    const piece = /'([^']*)'?|\$'((?:[^'\\]|\\[\s\S])*)'?|"((?:[^"\\]|\\[\s\S])*)"?|\\(\r?\n|[\s\S]?)|[^\s'"\\$]+|\$/y
    // A \ at the end of a line: the command goes on in the next one.
    const space = /(?:\s|\\\r?\n)*/y
    const pieceText = (match: RegExpExecArray): string => {
        const [all, single, ansi, double, escaped] = match as (string | undefined)[]
        if (ansi !== undefined) {
            return decodeAnsiC(ansi)
        }
        if (double !== undefined) {
            return double.replace(/\\\r?\n/g, '').replace(/\\(["\\$`])/g, '$1')
        }
        return single ?? escaped?.replace(/^\r?\n$/, '') ?? all!
    }

    const tokens: string[] = []
    let i = 0
    for (;;) {
        space.lastIndex = i
        i += space.exec(text)![0].length
        if (i >= text.length) {
            break
        }
        const start = i
        let word = ''
        while (i < text.length && !/\s/.test(text[i])) {
            piece.lastIndex = i
            const match = piece.exec(text)!
            word += pieceText(match)
            i += match[0].length
        }
        if (/^(\|\|?|&&?|;|\d?(>>?|<).*)$/.test(text.slice(start, i))) {
            break
        }
        tokens.push(word)
    }
    return tokens
}

/** The path in curl's `@path;type=…;filename=…`. */
function formFilePath (value: string): string {
    const match = /^@(?:"((?:[^"\\]|\\.)*)"|([^;]*))/.exec(value)
    return match?.[1]?.replace(/\\(.)/g, '$1') ?? match?.[2] ?? ''
}

/** `--data-urlencode`'s value as sent: `content`, `=content` or `name=content`. */
function urlencodeData (value: string): string {
    const idx = value.indexOf('=')
    const name = idx > 0 ? value.slice(0, idx + 1) : ''
    return name + encodeURIComponent(value.slice(idx + 1))
}

/** What a command's options said, before it's put together as a request. */
interface CurlCommand {
    method: HttpMethod
    urls: string[]
    headers: RequestHeader[]
    data: string[]
    /** `-d @file` */
    dataFile: string
    /** `-G`: the data goes into the URL. */
    dataInUrl: boolean
    formData: FormDataField[]
    auth: APIClientOptions['auth']
    sigV4: string
    tls: TLSConfig
    proxy: string
    timeout: number
}

function headerValue (cmd: CurlCommand, name: string): string | undefined {
    return cmd.headers.find(h => h.key.toLowerCase() === name)?.value
}

/** Puts one option in `cmd`, by its long name. One it doesn't know changes nothing. */
// eslint-disable-next-line complexity
function applyOption (cmd: CurlCommand, name: string, value: string): void {
    const addHeader = (key: string, v: string) => cmd.headers.push({ key, value: v, enabled: true })
    switch (name) {
        case 'request': {
            const m = value.toUpperCase() as HttpMethod
            if (KNOWN_METHODS.includes(m)) {
                cmd.method = m
            }
            break
        }
        case 'header': {
            const idx = value.indexOf(':')
            if (idx > 0) {
                addHeader(value.slice(0, idx).trim(), value.slice(idx + 1).trim())
            }
            break
        }
        case 'user-agent':
            addHeader('User-Agent', value)
            break
        case 'referer':
            addHeader('Referer', value)
            break
        case 'cookie':
            // Without a = it's a cookie file.
            if (value.includes('=')) {
                addHeader('Cookie', value)
            }
            break
        case 'user': {
            const [username, ...password] = value.split(':')
            cmd.auth = { type: 'basic', username, password: password.join(':') }
            break
        }
        case 'oauth2-bearer':
            cmd.auth = { type: 'bearer', token: value }
            break
        case 'aws-sigv4':
            cmd.sigV4 = value
            break
        case 'data':
        case 'data-ascii':
        case 'data-binary':
            if (value.startsWith('@')) {
                cmd.dataFile = value.slice(1)
            } else {
                cmd.data.push(value)
            }
            break
        case 'data-raw':
            cmd.data.push(value)
            break
        case 'data-urlencode':
            if (/^[^=]*@/.test(value)) {
                throw new Error('--data-urlencode with a file isn\'t supported')
            }
            cmd.data.push(urlencodeData(value))
            break
        case 'json':
            applyOption(cmd, 'data', value)
            if (!headerValue(cmd, 'content-type')) {
                addHeader('Content-Type', 'application/json')
            }
            if (!headerValue(cmd, 'accept')) {
                addHeader('Accept', 'application/json')
            }
            break
        case 'form':
        case 'form-string': {
            const idx = value.indexOf('=')
            const content = value.slice(idx + 1)
            const isFile = name === 'form' && content.startsWith('@')
            if (idx > 0) {
                cmd.formData.push({
                    key: value.slice(0, idx),
                    value: isFile ? '' : name === 'form' ? content.replace(/;type=[^;]*$/, '') : content,
                    filePath: isFile ? formFilePath(content) : undefined,
                    kind: isFile ? 'file' : 'text',
                    enabled: true,
                })
            }
            break
        }
        case 'get':
            cmd.dataInUrl = true
            break
        case 'head':
            cmd.method = 'HEAD'
            break
        case 'url':
            cmd.urls.push(value)
            break
        case 'insecure':
            cmd.tls.rejectUnauthorized = false
            break
        case 'cert':
            cmd.tls.clientCertPath = value
            break
        case 'key':
            cmd.tls.clientKeyPath = value
            break
        case 'cacert':
            cmd.tls.caPath = value
            break
        case 'proxy':
            cmd.proxy = /^\w+:\/\//.test(value) ? value : `http://${value}`
            break
        case 'max-time':
            cmd.timeout = Math.round(parseFloat(value) * 1000) || cmd.timeout
            break
        default:
            break
    }
}

function readCommand (args: string[]): CurlCommand {
    const cmd: CurlCommand = {
        method: 'GET',
        urls: [],
        headers: [],
        data: [],
        dataFile: '',
        dataInUrl: false,
        formData: [],
        auth: { type: 'none' },
        sigV4: '',
        tls: {},
        proxy: '',
        timeout: 30000,
    }
    let i = 0
    const next = (option: string): string => {
        if (i + 1 >= args.length) {
            throw new Error(`Missing value for ${option}`)
        }
        return args[++i]
    }
    for (; i < args.length; i++) {
        const arg = args[i]
        if (arg.startsWith('--')) {
            const name = arg.slice(2)
            applyOption(cmd, name, LONG_WITH_VALUE.has(name) ? next(arg) : '')
        } else if (arg.startsWith('-')) {
            // -sSL is three options, -XPOST is one with its value.
            for (let j = 1; j < arg.length; j++) {
                const letter = arg[j]
                const name = LONG_NAMES[letter] ?? ''
                if (SHORT_WITH_VALUE.includes(letter)) {
                    const attached = arg.slice(j + 1)
                    applyOption(cmd, name, attached ? attached : next(`-${letter}`))
                    break
                }
                applyOption(cmd, name, '')
            }
        } else {
            cmd.urls.push(arg)
        }
    }
    return cmd
}

/** The command's data as a body, with the Content-Type curl sends when the command has none. */
function curlBody (cmd: CurlCommand): Pick<APIClientOptions, 'body' | 'bodyType'> {
    const contentType = headerValue(cmd, 'content-type')?.toLowerCase() ?? FORM_TYPE
    if (!headerValue(cmd, 'content-type')) {
        cmd.headers.push({ key: 'Content-Type', value: FORM_TYPE, enabled: true })
    }
    if (cmd.dataFile) {
        if (cmd.data.length) {
            throw new Error('A command with both a data file and other data isn\'t supported')
        }
        return { body: '', bodyType: 'binary' }
    }
    const body = cmd.data.join('&')
    if (contentType.includes('json')) {
        return { body, bodyType: 'json' }
    }
    const lines = contentType.startsWith(FORM_TYPE) ? decodeFormBody(body) : null
    return lines === null ? { body, bodyType: 'text' } : { body: lines, bodyType: 'urlencoded' }
}

// ---- Public API ----------------------------------------------------

/**
 * Parse a cURL command into APIClientOptions. Throws with a helpful
 * message on the inputs we can't make sense of so the caller can
 * surface it in a toast.
 */
export function importCurl (input: string): APIClientOptions {
    if (!input || !/curl\b/i.test(input)) {
        throw new Error('Input does not look like a cURL command')
    }
    const tokens = tokenize(input)
    const cmd = readCommand(tokens.slice(tokens.findIndex(t => /(^|[\\/])curl(\.exe)?$/i.test(t)) + 1))
    const { headers } = cmd

    let url = cmd.urls.find(u => /^(https?:\/\/|\{\{)/i.test(u)) ?? cmd.urls.pop()
    if (!url) {
        throw new Error('No URL detected in cURL command')
    }
    if (!/^([a-z][\w+.-]*:\/\/|\{\{)/i.test(url)) {
        url = `http://${url}`
    }

    let content: Pick<APIClientOptions, 'body' | 'bodyType'> = { body: '', bodyType: 'none' }
    if (cmd.dataInUrl) {
        if (cmd.data.length) {
            url += (url.includes('?') ? '&' : '?') + cmd.data.join('&')
        }
    } else if (cmd.formData.length) {
        content = { body: '', bodyType: 'form-data' }
    } else if (cmd.data.length || cmd.dataFile) {
        content = curlBody(cmd)
    }
    // Also with -X GET: GET requests are sent without their body here.
    const method = content.bodyType !== 'none' && cmd.method === 'GET' ? 'POST' : cmd.method

    let { auth } = cmd
    const authHeader = headers.find(h => h.key.toLowerCase() === 'authorization')
    if (authHeader && /^bearer\s+/i.test(authHeader.value) && auth.type === 'none') {
        auth = { type: 'bearer', token: authHeader.value.replace(/^bearer\s+/i, '').trim() }
        // The Auth tab adds it: with both it would be sent twice.
        headers.splice(headers.indexOf(authHeader), 1)
    }
    if (cmd.sigV4) {
        // provider1:provider2:region:service
        const [, , region = 'us-east-1', service = 'execute-api'] = cmd.sigV4.split(':')
        auth = {
            type: 'awsSigV4',
            awsSigV4: { accessKeyId: auth.username ?? '', secretAccessKey: auth.password ?? '', region, service },
        }
    }

    return {
        url,
        method,
        headers,
        ...content,
        timeout: cmd.timeout,
        auth,
        formData: cmd.formData.length ? cmd.formData : undefined,
        binaryPath: cmd.dataFile || undefined,
        tls: Object.keys(cmd.tls).length ? cmd.tls : undefined,
        proxy: cmd.proxy || undefined,
    }
}

/** An encoded URL or form with its {{variables}} readable again: exports leave those in. */
function withVariables (encoded: string): string {
    return encoded.replace(/%7B%7B(?:%20|\+)*([\w.-]+)(?:%20|\+)*%7D%7D/gi, '{{$1}}')
}

/** The URL and headers as sent, with what the Auth tab and the body type add to them. */
function urlAndHeaders (opts: APIClientOptions): { url: string, headers: [string, string][] } {
    const headers = opts.headers
        .filter(h => h.enabled && h.key.trim())
        .map((h): [string, string] => [h.key, h.value])
    let { url } = opts
    const { auth } = opts
    if (auth.type === 'bearer' && auth.token) {
        headers.push(['Authorization', `Bearer ${auth.token}`])
    } else if (auth.type === 'oauth2' && auth.oauth2?.accessToken) {
        headers.push(['Authorization', `${auth.oauth2.tokenType ?? 'Bearer'} ${auth.oauth2.accessToken}`])
    } else if (auth.type === 'apikey' && auth.apiKeyName && auth.apiKeyValue) {
        if ((auth.apiKeyLocation ?? 'header') === 'header') {
            headers.push([auth.apiKeyName, auth.apiKeyValue])
        } else {
            url = withVariables(withQueryParam(url, auth.apiKeyName, auth.apiKeyValue))
        }
    }
    const contentType = sendsBody(opts.method) ? defaultContentType(opts.bodyType) : null
    if (contentType && !headers.some(([key]) => key.toLowerCase() === 'content-type')) {
        headers.push(['Content-Type', contentType])
    }
    return { url, headers }
}

/** The body as sent (null for form data and files), with its {{variables}} left in. */
function exportedBody (opts: APIClientOptions): string | null {
    const body = sendsBody(opts.method) ? textBody(opts) : null
    return body !== null && opts.bodyType === 'urlencoded' ? withVariables(body) : body
}

/**
 * Render the current request as a portable cURL command. We use
 * single-quoted args so embedded JSON quotes survive.
 */
export function exportCurl (opts: APIClientOptions): string {
    const { url, headers } = urlAndHeaders(opts)
    const parts: string[] = ['curl']
    if (opts.method === 'HEAD') {
        parts.push('-I')
    } else if (opts.method !== 'GET') {
        parts.push('-X', opts.method)
    }
    parts.push(shellQuote(url))
    for (const [key, value] of headers) {
        parts.push('-H', shellQuote(`${key}: ${value}`))
    }
    if (opts.auth.type === 'basic' && opts.auth.username) {
        parts.push('-u', shellQuote(`${opts.auth.username}:${opts.auth.password ?? ''}`))
    } else if (opts.auth.type === 'awsSigV4' && opts.auth.awsSigV4) {
        const aws = opts.auth.awsSigV4
        parts.push('--aws-sigv4', shellQuote(`aws:amz:${aws.region}:${aws.service}`))
        parts.push('-u', shellQuote(`${aws.accessKeyId}:${aws.secretAccessKey}`))
        if (aws.sessionToken) {
            parts.push('-H', shellQuote(`X-Amz-Security-Token: ${aws.sessionToken}`))
        }
    }
    const body = exportedBody(opts)
    if (sendsBody(opts.method)) {
        // curl calls a body without a Content-Type a form; the app doesn't.
        const untyped = !headers.some(([key]) => key.toLowerCase() === 'content-type')
        if (body) {
            if (untyped) {
                parts.push('-H', shellQuote('Content-Type: text/plain;charset=UTF-8'))
            }
            parts.push('--data-raw', shellQuote(body))
        } else if (opts.bodyType === 'form-data') {
            for (const f of opts.formData ?? []) {
                if (!f.enabled || !f.key) {continue}
                if (f.kind === 'file' && f.filePath) {
                    parts.push('-F', shellQuote(`${f.key}=@"${f.filePath.replace(/(["\\])/g, '\\$1')}"`))
                } else {
                    parts.push('--form-string', shellQuote(`${f.key}=${f.value}`))
                }
            }
        } else if (opts.bodyType === 'binary' && opts.binaryPath) {
            if (untyped) {
                parts.push('-H', shellQuote('Content-Type:'))
            }
            parts.push('--data-binary', shellQuote(`@${opts.binaryPath}`))
        }
    }
    if (opts.tls?.rejectUnauthorized === false) {
        parts.push('-k')
    }
    for (const [option, path] of [['--cert', opts.tls?.clientCertPath], ['--key', opts.tls?.clientKeyPath], ['--cacert', opts.tls?.caPath]]) {
        if (option && path) {
            parts.push(option, shellQuote(path))
        }
    }
    if (opts.proxy) {
        parts.push('-x', shellQuote(joinProxy(opts)))
    }
    return parts.join(' ')
}

/**
 * Render the current request as code in the requested target.
 * Targets are intentionally minimal: enough to copy/paste into a quick
 * script; not a full SDK generator.
 */
export type CodeTarget = 'fetch' | 'axios' | 'python' | 'go'

export function exportCode (opts: APIClientOptions, target: CodeTarget): string {
    const wire = urlAndHeaders(opts)
    const headers = Object.fromEntries(wire.headers)
    if (opts.auth.type === 'basic' && opts.auth.username) {
        headers['Authorization'] = 'Basic ' + b64(`${opts.auth.username}:${opts.auth.password ?? ''}`)
    }
    const body = exportedBody(opts)
    const hasBody = body !== null

    if (target === 'fetch') {
        return [
            `const res = await fetch(${JSON.stringify(wire.url)}, {`,
            `    method: ${JSON.stringify(opts.method)},`,
            `    headers: ${JSON.stringify(headers, null, 4)},`,
            ...(hasBody ? [`    body: ${JSON.stringify(body)},`] : []),
            '})',
            'const data = await res.text()',
            'console.log(res.status, data)',
        ].join('\n')
    }
    if (target === 'axios') {
        return [
            'import axios from \'axios\'',
            '',
            'const res = await axios({',
            `    url: ${JSON.stringify(wire.url)},`,
            `    method: ${JSON.stringify(opts.method)},`,
            `    headers: ${JSON.stringify(headers, null, 4)},`,
            ...(hasBody ? [`    data: ${JSON.stringify(body)},`] : []),
            `    timeout: ${opts.timeout},`,
            '})',
            'console.log(res.status, res.data)',
        ].join('\n')
    }
    if (target === 'python') {
        return [
            'import requests',
            '',
            `headers = ${JSON.stringify(headers, null, 4)}`,
            ...(hasBody ? [`data = ${JSON.stringify(body)}`] : []),
            'res = requests.request(',
            `    method=${JSON.stringify(opts.method)},`,
            `    url=${JSON.stringify(wire.url)},`,
            '    headers=headers,',
            ...(hasBody ? ['    data=data,'] : []),
            `    timeout=${(opts.timeout / 1000).toFixed(0)},`,
            ')',
            'print(res.status_code, res.text)',
        ].join('\n')
    }
    // go
    return [
        'package main',
        '',
        'import (',
        '    "fmt"',
        '    "io"',
        '    "net/http"',
        '    "strings"',
        ')',
        '',
        'func main() {',
        ...(hasBody
            ? [`    body := strings.NewReader(${JSON.stringify(body)})`,
                `    req, _ := http.NewRequest(${JSON.stringify(opts.method)}, ${JSON.stringify(wire.url)}, body)`]
            : [`    req, _ := http.NewRequest(${JSON.stringify(opts.method)}, ${JSON.stringify(wire.url)}, nil)`]),
        ...Object.entries(headers).map(([k, v]) => `    req.Header.Set(${JSON.stringify(k)}, ${JSON.stringify(v)})`),
        '    res, err := http.DefaultClient.Do(req)',
        '    if err != nil { panic(err) }',
        '    defer res.Body.Close()',
        '    out, _ := io.ReadAll(res.Body)',
        '    fmt.Println(res.StatusCode, string(out))',
        '}',
    ].join('\n')
}

/** Bind so callers can keep static-method style. */
export const Curl = { 'import': importCurl, 'export': exportCurl, code: exportCode }
