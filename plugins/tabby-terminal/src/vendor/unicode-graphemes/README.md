# @xterm/addon-unicode-graphemes (vendored)

Copied from xterm.js `addons/addon-unicode-graphemes` at commit
`08829c7eb6279dda2a9e86df901353a1a89858ca`, because the addon is not published to npm.
Unicode 18 data. MIT, see `LICENSE`.

Changes: the imports of xterm.js internals point at `unicodeService.ts`, a copy of the helpers
they used, and the addon no longer implements the unpublished typings' interface.

Replace this folder with the npm package once `@xterm/addon-unicode-graphemes` is released.
