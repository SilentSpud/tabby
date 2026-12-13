# Third-party notices

Parts of this plugin (notably the initial profile tree component) are adapted
from [Eugeny/tabby](https://github.com/Eugeny/tabby), used under the MIT
License:

```
MIT License

Copyright (c) Eugene Pankov and Tabby contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## DOMPurify

The custom SVG icon import feature is sanitized using
[DOMPurify](https://github.com/cure53/DOMPurify) (Cure53 and other
contributors), dual-licensed under the Apache License 2.0 and the Mozilla
Public License 2.0. See the `dompurify` npm package (embedded in this
plugin's bundle) for full license text.

## Iconify icon sets (Material Design Icons, Tabler Icons)

The icon picker's search results are sourced, in addition to Nerd Fonts
(via Tabby's own font, see below), from two icon sets distributed in
[Iconify](https://iconify.design) JSON format as the `@iconify-json/mdi` and
`@iconify-json/tabler` npm packages, embedded as static data in this plugin:

- **Material Design Icons** (https://github.com/Templarian/MaterialDesign),
  licensed under the Apache License 2.0.
- **Tabler Icons** (https://github.com/tabler/tabler-icons), licensed under
  the MIT License.

## dashboard-icons (self-hosted service logos)

The icon picker's search results also include
[homarr-labs/dashboard-icons](https://github.com/homarr-labs/dashboard-icons),
licensed under the Apache License 2.0. No npm package exists for this set —
it is vendored straight from the GitHub repository by
`scripts/vendor-dashboard-icons.js` into `src/dashboardIcons.json`, embedded
as static, offline data (no network access at runtime). See
`src/dashboardIcons.PROVENANCE.md` for the exact upstream commit, the size
cap applied, and how to regenerate.

**These files have been modified** (Apache License 2.0, section 4b). The
vendoring script rewrites each SVG once, at generation time, so that it can be
rendered inside a live document without interfering with the rest of the
application: an explicit `fill` is pinned on the root element so host CSS
cannot repaint the artwork, internal `id` attributes and the references to them
are prefixed per icon so gradients and clip paths cannot collide between two
icons shown side by side, and any embedded `<style>` block is scoped to its own
icon, with `@font-face` rules dropped. XML prologs, comments and `<script>`
elements are stripped. No artwork is otherwise altered.

The logos and marks depicted by these icons remain the property of their
respective owners; their inclusion here is solely to let a user identify a
self-hosted service by its own logo when naming an SSH profile or folder, not
an endorsement or affiliation of any kind, by either this plugin or the
services depicted.

## Nerd Fonts glyph names (via Tabby)

The Nerd Fonts glyph list comes from `tabby-core` (`loadNerdFontGlyphs()`), which bundles the
[Nerd Fonts](https://www.nerdfonts.com) symbols font (MIT; the glyphs keep their upstream licences).
This plugin only stores/searches class name strings (e.g. `"nf nf-md-server"`) that Tabby's own font
renders; it redistributes no font files or glyphs itself.
