# Bootstrap → Tailwind

The UI moved off Bootstrap onto Tailwind v4 and the SolidUI primitives in `plugins/tabby-core/src/ui/solidui/`.
Bootstrap is no longer loaded. This page maps what a plugin written against it should use instead.
ThemesService still sets the `--bs-*` colour variables, for third-party themes and plugins that bundle Bootstrap.

## Setup

- Every utility is prefixed: `tw:flex`, `tw:hover:bg-accent`, `tw:md:col-span-6`. The prefix comes first, then the
  variants. Arbitrary values work: `tw:max-w-[800px]`, `tw:text-[var(--theme-fg-more)]`.
- Tailwind scans `plugins/*/src` and `frontend/src` (`solidui.css`). Class names must appear literally in the source;
  never build them from pieces (`'tw:mt-' + n`).
- Colors come from the theme: `background`, `foreground`, `card`, `popover`, `muted(-foreground)`, `accent`,
  `border`, `input`, `ring`, `primary`, `secondary`, `destructive`, `warning`, `success`, `info`, each with
  `-foreground`. Prefer them to `--theme-*` arbitrary values.
- Join classes with `cn()` (clsx + tailwind-merge) when they are conditional or merged with `props.class`.
- Tailwind's Preflight resets elements; `solidui.css` puts back a little of Bootstrap's Reboot (body font,
  heading sizes, paragraph and list margins, link colour) in the `base` layer, so any unlayered stylesheet wins
  over it. Buttons and inputs are unstyled: use the primitives.
- Borders need `tw:border-solid` next to `tw:border`, `tw:border-b` and so on.

## Components (from `tabby-core`)

| Bootstrap | Use |
| --- | --- |
| `btn btn-primary` / `-secondary` / `-danger` / `-warning` / `-success` / `-info` | `<Button>` with `variant` `default` / `secondary` / `destructive` / `warning` / `success` / `info` |
| `btn-outline-*`, `btn-link`, icon-only toolbar buttons | `variant='outline'`, `'link'`, `'ghost'` |
| `btn-sm`, `btn-lg`, icon-only | `size='sm'`, `'lg'`, `'icon'`, `'icon-sm'` |
| a button that is an `<a>`, a `Dropdown.Toggle`, a label | `class={buttonVariants({ variant, size })}` |
| `btn-group` of radios (`btn-check`) | `<ToggleGroup>` |
| `form-control` | `<Input>`, `<Textarea>`; `inputClass()` for an input drawn by another component |
| `form-select`, `select.form-control` | `<NativeSelect>` |
| `form-check`, `form-switch` | `Checkbox`, `Toggle` (`ui/forms.tsx`) |
| `form-label`, `form-text` | `<Label>`; `tw:mt-1 tw:text-xs tw:text-muted-foreground` |
| `input-group`, `input-group-text` | `<InputGroup>`, `<InputGroupText>` |
| `modal-header` / `-title` / `-body` / `-footer`, `btn-close` | `ModalHeader`, `ModalTitle`, `ModalBody`, `ModalFooter`, `ModalCloseButton` |
| `list-group`, `list-group-flush` | `<List>`, `<List flush>` |
| `list-group-item`, `-action`, `.active` | `<ListItem>`, `<ListButton>`; `listItemClass({ action, active })` for other elements |
| `card`, `card-body`, `card-header` | `Card`, `CardContent`, `CardHeader`, `CardTitle` |
| `alert alert-*` | `<Alert variant>` (`default`, `info`, `warning`, `destructive`) |
| `badge`, `text-bg-*` | `<Badge variant>` |
| `progress`, `progress-bar` | `<Progress value>` |
| `nav nav-tabs`, `nav-pills` | `<Nav.List>` (tabs) or `<Nav.List variant='pills'>`; or SolidUI `Tabs` |
| `Dropdown`, `Accordion`, `Typeahead`, `tooltip` | unchanged API, already restyled |
| a right-click menu | `PlatformService.popupContextMenu(items, event)` for data-driven menus (the app's own menu on every platform, not a native one); `ContextMenu` + `ContextMenuTrigger` + `ContextMenuContent` around an element; `PointContextMenu` to open one at a point from your own handler |

The primitives mark their elements with `tabby-*` classes for tests and stylesheets: `tabby-modal-content`,
`tabby-input-group`, `tabby-list-item`,
`tabby-modal-body`, `tabby-dropdown-menu`, `tabby-dropdown-item`, `tabby-nav-link` (`data-selected`),
`tabby-tab-pane`, `tabby-accordion-item`, `tabby-accordion-button` (`data-expanded`). In tests prefer roles,
`aria-*` and these to `tw:` classes.

## Utilities

Bootstrap's spacing scale 0-5 is Tailwind's 0, 1, 2, 4, 6, 12: `mb-3` → `tw:mb-4`, `p-4` → `tw:p-6`, `ms-5` →
`tw:ms-12`. Same for `gap-*` and `g-*`. `ms`/`me`/`ps`/`pe` keep their names.

| Bootstrap | Tailwind |
| --- | --- |
| `d-flex`, `d-block`, `d-inline-flex`, `d-none` | `tw:flex`, `tw:block`, `tw:inline-flex`, `tw:hidden` |
| `flex-column`, `flex-grow-1`, `flex-shrink-0`, `flex-wrap` | `tw:flex-col`, `tw:grow`, `tw:shrink-0`, `tw:flex-wrap` |
| `align-items-*`, `align-self-*`, `justify-content-*` | `tw:items-*`, `tw:self-*`, `tw:justify-*` (`between`, `center`, `end`) |
| `w-100`, `h-100`, `w-50`, `w-auto` | `tw:w-full`, `tw:h-full`, `tw:w-1/2`, `tw:w-auto` |
| `text-muted`, `small` | `tw:text-muted-foreground`, `tw:text-sm` |
| `text-danger` / `-success` / `-warning` / `-info` / `-primary` | `tw:text-destructive` / `-success` / `-warning` / `-info` / `-primary` |
| `text-start`, `text-end`, `text-center` | `tw:text-left`, `tw:text-right`, `tw:text-center` |
| `fw-bold`, `fw-semibold`, `font-monospace`, `text-monospace` | `tw:font-bold`, `tw:font-semibold`, `tw:font-mono` |
| `text-truncate`, `text-nowrap`, `text-break`, `text-decoration-none` | `tw:truncate`, `tw:whitespace-nowrap`, `tw:break-words`, `tw:no-underline` |
| `rounded`, `border`, `border-bottom` | `tw:rounded-md`, `tw:border tw:border-solid tw:border-border`, `tw:border-b tw:border-solid tw:border-border` |
| `row` + `col-*`, `col-md-6` | `tw:grid tw:grid-cols-12 tw:gap-4` + `tw:col-span-*`, `tw:md:col-span-6`; or flex |
| `position-relative`, `overflow-hidden`, `opacity-50`, `visually-hidden` | `tw:relative`, `tw:overflow-hidden`, `tw:opacity-50`, `tw:sr-only` |

## Stylesheets

Component SCSS may stay for what utilities express badly (grid templates, `:has()`, scrollbars), but it must not
select Bootstrap classes (`.btn`, `.form-control`, `.list-group-item`, `.modal-body`, ...): select the component's own
classes. Replace Bootstrap's variables:

| Bootstrap | Theme |
| --- | --- |
| `--bs-body-bg`, `--bs-body-color` | `--theme-bg`, `--theme-fg` |
| `--bs-primary`, `--bs-danger`, ... | `--theme-primary`, `--theme-danger`, ... |
| `--bs-blue`, `--bs-red`, `--bs-green`, `--bs-yellow` | `--theme-info`, `--theme-danger`, `--theme-success`, `--theme-warning` |
| `--bs-border-color`, `--bs-secondary-color`, `--bs-gray` | `--theme-bg-more-2`, `--theme-fg-more-2`, `--theme-fg-more-2` |
| `rgba(var(--bs-dark-rgb), .5)` | `color-mix(in srgb, var(--theme-dark) 50%, transparent)` |
| `--bs-border-radius` | `4px` |
