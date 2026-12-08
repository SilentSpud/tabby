/**
 * Allow-list HTML sanitizer for rendered Markdown (release notes). Replaces
 * Angular's `DomSanitizer.sanitize(SecurityContext.HTML, …)`: unknown elements
 * are unwrapped (their text kept), dangerous ones dropped with their content,
 * attributes filtered, and URLs restricted to http(s), mailto and fragments.
 */
const ALLOWED_TAGS = new Set([
    'a', 'abbr', 'b', 'blockquote', 'br', 'code', 'del', 'details', 'div', 'em', 'h1', 'h2', 'h3', 'h4', 'h5',
    'h6', 'hr', 'i', 'img', 'kbd', 'li', 'ol', 'p', 'pre', 's', 'small', 'span', 'strong', 'sub', 'summary',
    'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul',
])
const DROPPED_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'form', 'link', 'meta', 'svg', 'math'])
const ALLOWED_ATTRIBUTES = new Set(['href', 'src', 'alt', 'title', 'width', 'height', 'align', 'colspan', 'rowspan', 'start', 'open'])
const URL_ATTRIBUTES = new Set(['href', 'src'])
const SAFE_URL = /^(?:https?:|mailto:|#)/i

function clean (node: Node): void {
    for (const child of Array.from(node.childNodes)) {
        if (child.nodeType === Node.COMMENT_NODE) {
            child.remove()
            continue
        }
        if (child.nodeType !== Node.ELEMENT_NODE) {
            continue
        }
        const element = child as Element
        const tag = element.tagName.toLowerCase()
        if (DROPPED_TAGS.has(tag)) {
            element.remove()
            continue
        }
        clean(element)
        if (!ALLOWED_TAGS.has(tag)) {
            element.replaceWith(...Array.from(element.childNodes))
            continue
        }
        for (const attribute of Array.from(element.attributes)) {
            const name = attribute.name.toLowerCase()
            if (!ALLOWED_ATTRIBUTES.has(name) || URL_ATTRIBUTES.has(name) && !SAFE_URL.test(attribute.value.trim())) {
                element.removeAttribute(attribute.name)
            }
        }
    }
}

export function sanitizeHtml (html: string): string {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
    clean(doc.body)
    return doc.body.innerHTML
}
