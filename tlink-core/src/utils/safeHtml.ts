/**
 * HTML that isn't the app's own code: a profile's icon (it can arrive with
 * config sync or an imported profile), release notes. The window it's shown in
 * can use Node, so a script in it could run anything on this computer. Only
 * what is listed here is shown; scripts, event handlers and frames are not.
 */
const HTML_TAGS = new Set([
    'a', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'details', 'div', 'dl', 'dt', 'em',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'ol', 'p', 'pre',
    's', 'small', 'span', 'strong', 'sub', 'summary', 'sup',
    'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
])

const SVG_TAGS = new Set([
    'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'style',
    'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'image',
    'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker', 'filter',
    'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR',
    'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset',
])

/** Not shown, and neither is what's inside; anything else unknown shows its contents. */
const DROPPED_WITH_CONTENTS = new Set([
    'script', 'style', 'template', 'noscript', 'iframe', 'object', 'embed', 'foreignObject', 'metadata', 'math',
    'textarea', 'select', 'title', 'xmp', 'noembed', 'noframes',
])

const HTML_ATTRIBUTES = new Set([
    'align', 'alt', 'aria-hidden', 'aria-label', 'class', 'colspan', 'height', 'href', 'open', 'role',
    'rowspan', 'src', 'start', 'style', 'title', 'width',
])

export type SafeHtmlKind = 'html' | 'svg'

/** What happens to an element: shown, only its contents shown, or left out with its contents. */
export function elementRule (kind: SafeHtmlKind, tag: string): 'show' | 'contents' | 'drop' {
    if ((kind === 'svg' ? SVG_TAGS : HTML_TAGS).has(tag)) {
        return 'show'
    }
    // An unknown SVG element (an animation, a link) can act on the ones around it.
    return kind === 'svg' || DROPPED_WITH_CONTENTS.has(tag) ? 'drop' : 'contents'
}

/** CSS that loads nothing: `url(#…)` points inside the same picture. */
export function isSafeCss (css: string): boolean {
    return !/@import|\\|image-set|url\(\s*(?!["']?\s*#)/i.test(css)
}

// eslint-disable-next-line @typescript-eslint/max-params
export function isSafeAttribute (kind: SafeHtmlKind, tag: string, name: string, value: string): boolean {
    const attribute = name.toLowerCase()
    // The browser ignores these inside an address: "java\nscript:" is "javascript:".
    // eslint-disable-next-line no-control-regex
    const address = value.replace(/[\u0000-\u0020]/g, '')
    // Drawing programs add their own (`inkscape:label`), and HTML allows names
    // that can't be set again (`a"b`).
    if (attribute.startsWith('on') || !/^([a-z][a-z0-9-]*|xlink:href|xml:space)$/.test(attribute)) {
        return false
    }
    if (kind === 'svg') {
        if (attribute === 'href' || attribute === 'xlink:href') {
            return address.startsWith('#') || tag === 'image' && /^data:image\//i.test(address)
        }
        return attribute !== 'src' && isSafeCss(value)
    }
    if (!HTML_ATTRIBUTES.has(attribute)) {
        return false
    }
    switch (attribute) {
        case 'href':
            return tag === 'a' && /^(https?:\/\/|mailto:)/i.test(address)
        case 'src':
            return tag === 'img' && /^(https?:\/\/|data:image\/)/i.test(address)
        case 'style':
            return isSafeCss(value)
        default:
            return true
    }
}

/**
 * The parts of `html` that are safe to show. Read in a separate document,
 * where nothing loads or runs, then rebuilt element by element (not turned
 * back into text, which the browser could read differently the second time).
 */
export function safeHtml (html: string): DocumentFragment {
    const result = document.createDocumentFragment()
    const copy = (from: Node, to: Node) => {
        for (const child of Array.from(from.childNodes)) {
            if (child.nodeType === Node.TEXT_NODE) {
                to.appendChild(document.createTextNode(child.nodeValue ?? ''))
            }
            if (child.nodeType !== Node.ELEMENT_NODE) {
                continue
            }
            const element = child as Element
            const kind = element.namespaceURI === 'http://www.w3.org/2000/svg' ? 'svg' : 'html'
            const tag = element.localName
            const rule = elementRule(kind, tag)
            if (rule === 'contents') {
                copy(element, to)
            }
            if (rule !== 'show' || kind === 'svg' && tag === 'style' && !isSafeCss(element.textContent ?? '')) {
                continue
            }
            const shown = document.createElementNS(element.namespaceURI, tag)
            for (const { name, namespaceURI, value } of Array.from(element.attributes)) {
                if (!isSafeAttribute(kind, tag, name, value)) {
                    continue
                }
                if (namespaceURI) {
                    shown.setAttributeNS(namespaceURI, name, value)
                } else if (!name.includes(':')) {
                    shown.setAttribute(name, value)
                }
            }
            copy(element, shown)
            to.appendChild(shown)
        }
    }
    copy(new DOMParser().parseFromString(html, 'text/html').body, result)
    return result
}
