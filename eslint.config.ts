// ESLint 10 flat config for the Vite + Solid 2 code base (replaces the Angular-era .eslintrc.yml)
import js from '@eslint/js'
import stylistic from '@stylistic/eslint-plugin'
import solid from 'eslint-plugin-solid/configs/v2'
import tsdoc from 'eslint-plugin-tsdoc'
import globals from 'globals'
import type { TSESLint } from '@typescript-eslint/utils'
import tseslint from 'typescript-eslint'

const tsFiles = ['**/*.ts', '**/*.tsx']

export default tseslint.config(
    {
        ignores: [
            '.claude/**',
            '**/node_modules/**',
            '**/dist/**',
            'frontend/dist-*/**',
            '**/typings/**',
            '**/target/**',
            'src-tauri/gen/**',
            'docs/**',
            // Tabby Web checks its own TypeScript (web/AGENTS.md)
            'web/**',
            'plugins/tabby-sidebar/src/dashboardIcons.json',
            // Third-party code kept as released (each folder's README.md)
            'plugins/*/src/vendor/**',
        ],
    },

    js.configs.recommended,

    // Plugin fixtures, in JavaScript as plugins are published
    {
        files: ['**/*.js'],
        languageOptions: { globals: { ...globals.browser } },
    },

    // TypeScript, type-aware
    ...tseslint.configs.recommendedTypeChecked.map(config => ({ ...config, files: tsFiles })),
    {
        files: tsFiles,
        languageOptions: {
            parserOptions: {
                project: ['./tsconfig.json', './tsconfig.node.json', './scripts/typings-check/tsconfig.json'],
                tsconfigRootDir: import.meta.dirname,
            },
            globals: { ...globals.browser },
        },
        plugins: { '@stylistic': stylistic, tsdoc },
        rules: {
            // TypeScript checks these itself
            'no-undef': 'off',
            'no-redeclare': 'off',

            // Code style (as in the previous config)
            '@stylistic/semi': ['error', 'never'],
            '@stylistic/indent': ['error', 4, { SwitchCase: 1, ignoredNodes: ['JSXElement', 'JSXElement *', 'JSXFragment', 'JSXFragment *', 'PropertyDefinition[decorators]'] }],
            '@stylistic/quotes': ['error', 'single', { allowTemplateLiterals: 'always', avoidEscape: true }],
            '@stylistic/comma-dangle': ['error', 'always-multiline'],
            '@stylistic/brace-style': ['error', '1tbs', { allowSingleLine: true }],
            '@stylistic/computed-property-spacing': ['error', 'never'],
            '@stylistic/eol-last': 'error',
            '@stylistic/no-trailing-spaces': 'error',
            '@stylistic/no-multiple-empty-lines': 'error',
            '@stylistic/no-mixed-spaces-and-tabs': 'error',
            '@stylistic/space-before-function-paren': ['error', 'always'],
            curly: 'error',
            'no-empty': ['error', { allowEmptyCatch: true }],
            // Regex escapes are kept where they help reading (e.g. `\-` in character classes)
            'no-useless-escape': 'off',
            // Defensive initial values before `try`/`if` are a deliberate pattern here
            'no-useless-assignment': 'off',
            eqeqeq: ['error', 'smart'],
            'no-var': 'error',
            'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }],
            'block-scoped-var': 'error',

            // Doc comments: TSDoc's syntax and tags, plus the ones in tsdoc.json
            'tsdoc/syntax': 'error',

            // Semantics
            '@typescript-eslint/no-unused-vars': ['error', {
                vars: 'all',
                args: 'after-used',
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
                destructuredArrayIgnorePattern: '^_',
                caughtErrors: 'none',
            }],
            '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
            '@typescript-eslint/no-floating-promises': 'off',
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-unsafe-argument': 'off',
            '@typescript-eslint/no-unsafe-assignment': 'off',
            '@typescript-eslint/no-unsafe-call': 'off',
            '@typescript-eslint/no-unsafe-member-access': 'off',
            '@typescript-eslint/no-unsafe-return': 'off',
            '@typescript-eslint/require-await': 'off',
            '@typescript-eslint/restrict-template-expressions': 'off',
            '@typescript-eslint/no-unsafe-enum-comparison': 'off',
            '@typescript-eslint/prefer-promise-reject-errors': 'off',
            // Off as in the previous config: many assertions document intent or narrow DOM types
            '@typescript-eslint/no-unnecessary-type-assertion': 'off',
            // Off as in the previous config: `'linux' | 'macos' | string` documents the known values
            '@typescript-eslint/no-redundant-type-constituents': 'off',
            // Walking parent chains starts from `this` (DI injectors, tab trees)
            '@typescript-eslint/no-this-alias': ['error', { allowedNames: ['injector', 'tab'] }],
        },
    },

    // Solid 2 (eslint-plugin-solid's `v2` preset) for the frontend and the packages
    {
        ...solid as TSESLint.FlatConfig.Config,
        files: ['frontend/src/**/*.{ts,tsx}', 'plugins/tabby-*/src/**/*.{ts,tsx}'],
    },

    // Node-side TypeScript: scripts, tool configs and `node:test` suites
    {
        files: ['*.config.ts', 'frontend/vite.config.ts', 'frontend/projectInfo.ts', 'scripts/**/*.ts', 'plugins/tabby-*/scripts/**/*.ts', 'plugins/tabby-*/test/**/*.ts', 'plugins/tabby-*/e2e/**/*.ts'],
        languageOptions: { globals: { ...globals.node } },
    },

    // Tests build fixtures and mocks: they read props outside tracked scopes, assert on
    // unbound mock methods and throw plain `{ kind, message }` objects like Tauri's `invoke`
    {
        files: ['**/*.test.ts', '**/*.test.tsx', 'plugins/tabby-*/test/**/*.ts'],
        rules: {
            'solid/reactivity': 'off',
            '@typescript-eslint/unbound-method': 'off',
            '@typescript-eslint/only-throw-error': 'off',
        },
    },
    {
        // The object is parsed as JSON by the Rust test algorithms::tests::ts_shim_lists_match
        files: ['plugins/tabby-tauri/src/russh/supportedAlgorithms.ts'],
        rules: {
            '@stylistic/quotes': 'off',
            '@stylistic/comma-dangle': 'off',
        },
    },
)
