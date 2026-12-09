#!/usr/bin/env node
// Extracts translatable strings from the tabby-* sources into locale/app.pot
import sh from 'shelljs'
import fs from 'node:fs/promises'
import log from 'npmlog'
import { GettextExtractor, JsExtractors } from 'gettext-extractor'

let extractor = new GettextExtractor()

const tempOutput = 'locale/app.new.pot'
const pot = 'locale/app.pot'

;(async () => {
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

    // Keys the parser cannot see because the code passes them through a constant.
    // Without them `i18n:update` would mark their translations obsolete.
    for (const message of [
        { text: 'id.port-forwarding.dynamic', context: '[Dynamic] port forwarding' },
        { text: 'id.port-forwarding.dynamic' },
    ]) {
        extractor.addMessage({
            ...message,
            references: ['tabby-ssh/src/components/sshPortForwardingConfig.component.tsx'],
            comments: ['Label of the "dynamic" port forwarding type'],
        })
    }

    extractor.savePotFile(tempOutput)
    extractor.printStats()

    if (sh.which('msgcat')) {
        // sorted and de-duplicated, as before
        sh.exec(`msgcat -s ${tempOutput} > ${pot}`, { fatal: true })
        await fs.rm(tempOutput)
    } else {
        log.warn('msgcat', 'gettext is not installed; writing the template unsorted')
        await fs.rename(tempOutput, pot)
    }
})()
