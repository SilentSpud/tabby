import * as url from 'url'
const __dirname = url.fileURLToPath(new URL('.', import.meta.url))

import config from '../webpack.plugin.config.mjs'

export default () => {
    const c = config({
        name: 'better-sidebar',
        dirname: __dirname,
        externals: ['http', 'crypto'],
    })
    // This plugin imports its stylesheets for their side effect
    // (`import './x.component.scss'`) instead of listing them in `styleUrls`,
    // so every stylesheet must be injected into the page. The shared config
    // turns `*.component.scss` into strings for Angular, which would drop them.
    c.module.rules = c.module.rules.filter(r => String(r.test) !== String(/\.scss$/))
    c.module.rules.push({ test: /\.scss$/, use: ['style-loader', 'css-loader', 'sass-loader'] })
    // The icon sets are split into lazily loaded chunks; keep their names readable.
    c.output.chunkFilename = '[name].js'
    c.optimization.chunkIds = 'named'
    return c
}
