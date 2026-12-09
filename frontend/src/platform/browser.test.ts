import { describe, expect, it } from 'vitest'
import { isWebURL } from './browser'

describe('browser platform openExternal', () => {
    it('opens web and mail links', () => {
        for (const url of ['https://example.org/a?b#c', 'http://10.0.0.1:8080', 'mailto:a@b.c', 'ftp://h/x', ' https://x ']) {
            expect(isWebURL(url), url).toBe(true)
        }
    })

    it('refuses URLs that would run in this origin or reach the OS', () => {
        for (const url of ['javascript:void//%0aalert%281%29', 'JavaScript:alert(1)', 'data:text/html,<script>x()</script>', 'vbscript:x', 'file:///etc/passwd', 'blob:https://x/y', 'not a url', '']) {
            expect(isWebURL(url), url).toBe(false)
        }
    })
})
