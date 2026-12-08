// Bundles e2e/streams.ts into frontend/dist for the real-app stream test (see run.sh).
const path = require('path')

module.exports = {
    mode: 'development',
    devtool: false,
    target: 'web',
    entry: path.resolve(__dirname, 'streams.ts'),
    output: {
        path: path.resolve(__dirname, '../../frontend/dist'),
        filename: 'e2e-streams.js',
    },
    resolve: {
        extensions: ['.ts', '.js', '.mjs'],
        modules: [path.resolve(__dirname, '../node_modules'), 'node_modules'],
    },
    module: {
        rules: [{
            test: /\.ts$/,
            loader: 'ts-loader',
            options: { transpileOnly: true, compilerOptions: { module: 'es2020', target: 'es2020', moduleResolution: 'node', declaration: false } },
        }],
    },
}
