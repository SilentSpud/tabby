# Nerd Fonts Symbols

From [Nerd Fonts](https://github.com/ryanoasis/nerd-fonts) v3.5.1 (MIT, see `LICENSE`; the glyphs keep their
own upstream licences, listed in the Nerd Fonts README):

- `SymbolsNerdFont-Regular.woff2`, `SymbolsNerdFontMono-Regular.woff2`: the TTFs in the release's
  `NerdFontsSymbolsOnly.zip`, converted unchanged with fontTools
  (`TTFont(path).flavor = 'woff2'`, then `save`).
- `nerdFont.css`, `glyphs.json`, `legacyIcons.json`: generated from the tag's `glyphnames.json` (and Font Awesome
  Free 6.7.2's `metadata/icons.yml` for `legacyIcons.json`) by `scripts/generate-nerd-font.mjs`.

To update, download both from the new tag, convert the fonts, and rerun the script.
