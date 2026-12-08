#!/usr/bin/env node
import sh from 'shelljs'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as vars from './vars.mjs'
import log from 'npmlog'
import { GettextExtractor, JsExtractors, HtmlExtractors } from 'gettext-extractor'

let extractor = new GettextExtractor()

const tempOutput = 'locale/app.new.pot'
const pot = 'locale/app.pot'
const tempHtml = 'locale/tmp-html'

/**
 * Renders the remaining Angular Pug templates to HTML so that their
 * `translate` attributes can be extracted. Ported packages have no `.pug`
 * files left; this step goes away with the last of them.
 */
async function compilePug () {
    const templates = vars.builtinPlugins.flatMap(plugin => sh.find(`${plugin}/src`).filter(f => f.endsWith('.pug')))
    if (!templates.length) {
        return
    }
    const pug = (await import('pug')).default
    for (const file of templates) {
        const target = path.join(tempHtml, file.replace(/\.pug$/, '.html'))
        try {
            const html = pug.renderFile(file, { doctype: 'html', pretty: true, require: () => '' })
            await fs.mkdir(path.dirname(target), { recursive: true })
            await fs.writeFile(target, html)
        } catch (error) {
            log.warn('compile-pug', file, error.message.split('\n')[0])
        }
    }
    log.info('compile-pug', `${templates.length} templates`)
}

;(async () => {
    sh.rm('-rf', tempHtml)
    sh.mkdir('-p', tempHtml)
    await compilePug()

    log.info('extract-ts')
    extractor.createJsParser([
        JsExtractors.callExpression('this.translate.instant', {
            arguments: { text: 0 },
        }),
        JsExtractors.callExpression('translate.instant', {
            arguments: { text: 0 },
        }),
        JsExtractors.callExpression('_', {
            arguments: { text: 0 },
        }),
        // Solid components: `const t = useTranslate()` ... `t('...')`
        JsExtractors.callExpression('t', {
            arguments: { text: 0 },
        }),
    ]).parseFilesGlob('./tabby-*/src/**/*.{ts,tsx}', { ignore: './tabby-*/src/**/*.test.{ts,tsx}' })

    log.info('extract-pug')
    const options = {
        attributes: {
            context: 'translatecontext',
        },
    }
    extractor.createHtmlParser([
        HtmlExtractors.elementContent('translate, [translate=""]', options),
        HtmlExtractors.elementAttribute('[translate*=" "]', 'translate', options),
    ]).parseFilesGlob(`${tempHtml}/**/*.html`)

    extractor.savePotFile(tempOutput)
    extractor.printStats()

    sh.rm('-r', tempHtml)
    if (sh.which('msgcat')) {
        // sorted and de-duplicated, as before
        sh.exec(`msgcat -s ${tempOutput} > ${pot}`, { fatal: true })
        await fs.rm(tempOutput)
    } else {
        log.warn('msgcat', 'gettext is not installed; writing the template unsorted')
        await fs.rename(tempOutput, pot)
    }
})()
