import { elementRule, isSafeAttribute, isSafeCss } from '../src/utils/safeHtml'

// The DOM part (safeHtml) needs a browser; these are the decisions it makes.
describe('safeHtml', () => {
    it('leaves out everything that runs or loads another page', () => {
        for (const tag of ['script', 'iframe', 'object', 'embed', 'template', 'style', 'math']) {
            expect(elementRule('html', tag)).toBe('drop')
        }
        for (const tag of ['script', 'foreignObject', 'animate', 'set', 'a', 'handler']) {
            expect(elementRule('svg', tag)).toBe('drop')
        }
    })

    it('shows icons and release notes', () => {
        for (const tag of ['i', 'img', 'h2', 'ul', 'li', 'a', 'code', 'table', 'blockquote']) {
            expect(elementRule('html', tag)).toBe('show')
        }
        for (const tag of ['svg', 'path', 'linearGradient', 'feGaussianBlur', 'clipPath', 'use']) {
            expect(elementRule('svg', tag)).toBe('show')
        }
        expect(elementRule('html', 'center')).toBe('contents')
    })

    it('never keeps an event handler', () => {
        for (const name of ['onerror', 'ONERROR', 'onload', 'onclick', 'onbegin', 'onanimationstart']) {
            expect(isSafeAttribute('html', 'img', name, 'x()')).toBe(false)
            expect(isSafeAttribute('svg', 'svg', name, 'x()')).toBe(false)
        }
    })

    it('keeps web and email links only', () => {
        expect(isSafeAttribute('html', 'a', 'href', 'https://example.com/x')).toBe(true)
        expect(isSafeAttribute('html', 'a', 'href', 'mailto:a@example.com')).toBe(true)
        for (const href of ['javascript:x()', ' java\nscript:x()', 'JavaScript:x()', 'file:///etc/hosts', 'data:text/html,x', 'vbscript:x', '/relative', '//example.com']) {
            expect(isSafeAttribute('html', 'a', 'href', href)).toBe(false)
        }
    })

    it('loads pictures from the web or from the text itself, not from files or file shares', () => {
        expect(isSafeAttribute('html', 'img', 'src', 'https://example.com/x.png')).toBe(true)
        expect(isSafeAttribute('html', 'img', 'src', 'data:image/png;base64,AAAA')).toBe(true)
        for (const src of ['file://server/share/x.png', '\\\\server\\share\\x.png', 'x:none', 'data:text/html,x']) {
            expect(isSafeAttribute('html', 'img', 'src', src)).toBe(false)
        }
        expect(isSafeAttribute('html', 'img', 'srcset', 'https://example.com/x.png 2x')).toBe(false)
        expect(isSafeAttribute('html', 'a', 'id', 'app-root')).toBe(false)
    })

    it('keeps references inside an SVG picture and nothing outside it', () => {
        expect(isSafeAttribute('svg', 'use', 'xlink:href', '#A')).toBe(true)
        expect(isSafeAttribute('svg', 'rect', 'fill', 'url(#a)')).toBe(true)
        expect(isSafeAttribute('svg', 'path', 'style', 'fill:#73ba25;fill-opacity:1')).toBe(true)
        expect(isSafeAttribute('svg', 'use', 'href', 'https://example.com/x.svg#a')).toBe(false)
        expect(isSafeAttribute('svg', 'image', 'href', 'https://example.com/x.png')).toBe(false)
        expect(isSafeAttribute('svg', 'rect', 'fill', 'url(https://example.com/x)')).toBe(false)
    })

    it('leaves out names that can\'t be set on the copy', () => {
        for (const name of ['xmlns:svg', 'inkscape:label', 'sodipodi:docname', 'a"b', '=x', '1a']) {
            expect(isSafeAttribute('svg', 'svg', name, 'x')).toBe(false)
        }
        expect(isSafeAttribute('svg', 'svg', 'viewBox', '0 0 1 1')).toBe(true)
        expect(isSafeAttribute('svg', 'svg', 'xml:space', 'preserve')).toBe(true)
    })

    it('refuses CSS that loads something', () => {
        expect(isSafeCss('.a{fill:url("#g")}')).toBe(true)
        for (const css of ['@import "x"', 'background:url(https://example.com)', 'background:URL( "//x")', 'background:u\\72l(x)', 'background:image-set("x" 1x)']) {
            expect(isSafeCss(css)).toBe(false)
        }
    })
})
