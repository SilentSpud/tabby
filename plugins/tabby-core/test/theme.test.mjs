import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as sass from 'sass'
import { JSDOM } from 'jsdom'

const here = path.dirname(fileURLToPath(import.meta.url))
const nodeModules = path.join(here, '../../../node_modules')
const themeCss = sass.compile(path.join(here, '../src/theme.new.scss'), {
    // webpack-style `~package/...` imports, as the Vite config resolves them
    importers: [{ findFileUrl: url => url.startsWith('~') ? pathToFileURL(path.join(nodeModules, url.slice(1))) : null }],
    quietDeps: true,
    logger: sass.Logger.silent,
}).css

/** The fill the theme's rules give the element `selector` in `html` (jsdom matches the selectors) */
function themeFill (html, selector) {
    const { window } = new JSDOM(`<body>${html}</body>`)
    const target = window.document.querySelector(selector)
    const sheet = new window.CSSStyleSheet()
    sheet.replaceSync(themeCss)
    let fill = ''
    for (const rule of sheet.cssRules) {
        if (rule instanceof window.CSSStyleRule && rule.style.getPropertyValue('fill') && target.matches(rule.selectorText)) {
            fill = rule.style.getPropertyValue('fill')
        }
    }
    return fill
}

describe('theme: SVG icons in list rows', () => {
    it('tints a plain icon SVG', () => {
        assert.equal(themeFill('<a class="list-group-item"><svg id="t"></svg></a>', '#t'), 'var(--bs-body-color)')
    })

    it('leaves a profile\'s own SVG icon with its authored colours', () => {
        const icon = '<svg id="t" fill="#e44"><g><path id="p" /></g></svg>'
        const html = `<a class="list-group-item"><profile-icon><div class="icon">${icon}</div></profile-icon></a>`
        assert.equal(themeFill(html, '#t'), '')
        assert.equal(themeFill(html, '#p'), '')
    })
})
