# Upstream

This package is the [tabby-better-sidebar](https://github.com/TooMuhtsh/tabby-better-sidebar)
plugin by TooMuhtsh (MIT, see `LICENSE` and `THIRD-PARTY-NOTICES.md`), built into Tabby in place
of the former profile tree sidebar.

Imported from upstream commit `e8f3726098c6a0b793a0e677188718e082f50728` (plugin version 1.0.11).

Changes made for the built-in version:

- Built with Tabby's shared `webpack.plugin.config.mjs` and root `tsconfig.json` (`webpack.config.mjs`,
  `tsconfig.json`, `tsconfig.typings.json` replace the plugin's own).
- Removed the vendored `tabby-ssh` typings (`src/types/tabby-ssh`); the plugin now compiles against
  `plugins/tabby-ssh/src` from this repository.
- Removed the standalone publishing setup (GitHub workflow, `package-lock.json`, source map stripping)
  and the upstream `.AIRules` documentation folder.
