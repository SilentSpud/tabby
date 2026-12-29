# Porting Angular components to Solid 2

How to turn an Angular 15 component (class + Pug + SCSS) into a Solid 2 `.tsx` component on top of
`tabby-core`'s DI container (`plugins/tabby-core/src/di`) and UI primitives (`plugins/tabby-core/src/ui`).
Read this together with CONTRACTS.md §3.3–3.5.

Worked examples, each with tests, live next to the originals:

| Example | Angular original | Solid port | Shows |
|---|---|---|---|
| 1 | `plugins/tabby-core/src/components/promptModal.component.{ts,pug}` | `promptModal.component.tsx` | modal, `@Input`, `[(ngModel)]`, `@ViewChild` focus, `*ngIf`, key events |
| 2 | `plugins/tabby-terminal/src/components/streamProcessingSettings.component.{ts,pug}` | `streamProcessingSettings.component.tsx` | settings form, dropdown + `*ngFor`, `<select>` with `null` values, translations, editing a store |
| 3 | `plugins/tabby-core/src/components/transfersMenu.component.{ts,pug,scss}` (deleted) | `transfersMenu.component.tsx` + `transfersMenu.component.css` | `*ngFor` over mutable objects, `@HostBinding`, two-way `@Output`, inline SVG, tooltip, progress bar, `filesize`, async confirm |

Tests: `plugins/tabby-core/src/components/examples.test.tsx`, `plugins/tabby-terminal/src/components/streamProcessingSettings.test.tsx`.

---

## 0. Checklist per component

1. Create `x.component.tsx` beside `x.component.ts` (same base name). Delete the `.ts` and `.pug` once nothing
   Angular uses them any more (usually when the whole package is ported).
2. `@Component` class → function component. `@Input` → props, `@Output` → `onX` callback props.
3. Pug → JSX with the mapping in §3. Bootstrap classes become primitives and `tw:` utilities (`TAILWIND.md`).
4. `styleUrls` → `import './x.css'`, with `:host` replaced by a root class (§1.3).
5. Injected services → `useService(Token)` (or `inject(Token)`) in the component body.
6. Mutable state → `createSignal` / `createStore`. Values that Angular picked up through change detection need an
   explicit signal (§4.6).
7. ng-bootstrap, cdk and ngx-* → `plugins/tabby-core/src/ui` (§6, §7).
8. Translations → `const t = useTranslate()` and `t('literal')` (§9).
9. Test with `bun test` (§11). `bun run test:frontend -- <name>`, then `bun run typecheck`.

---

## 1. Files, imports and build

### 1.1 Where things go

- Components: `plugins/tabby-*/src/**/x.component.tsx`, beside the Angular file. Services stay in `.ts`.
- (During the migration every `plugins/tabby-*/tsconfig.json` excluded the Solid files from the Angular webpack build; both
  are gone, and the root `tsconfig.json` now type-checks every `plugins/tabby-*/src`.)
- The frontend type-checks `../tabby-*/src/**/*.tsx` (frontend/tsconfig.json), so a `.tsx` and everything it imports
  must compile under TypeScript 5 `strict` with `noImplicitAny: false`. Don't import Angular files (`@angular/*`,
  `@ng-bootstrap/*`, `@ngx-translate/*`) from a `.tsx`. If a type lives in a file that still imports Node or Angular
  code, copy the type into the `.tsx` with a comment (example 2 does this).

### 1.2 Imports while both versions exist

`./x.component` resolves to the Angular `.ts` in TypeScript. While both files exist, **import the Solid one with
its extension**:

```ts
import { PromptModal } from './promptModal.component.tsx'   // allowImportingTsExtensions is on
```

Vite also prefers `.tsx` over `.ts` (`resolve.extensions` in frontend/vite.config.ts), so the bundle never pulls in
an Angular sibling by accident. Drop the extension once the `.ts` is gone.

Inside tabby-core, import the primitives relatively (`'../ui'`, `'../di'`). Other packages import from
`'tabby-core'`, which resolves to `plugins/tabby-core/src/index.ts` (the `definePlugin()` module; it exports the DI
container, the UI layer and every service).

### 1.3 Styles

`styleUrls: ['./x.component.scss']` becomes a plain side-effect import of a `.css` file: the styles are plain CSS
with native nesting, which Lightning CSS lowers for the WebViews. There is no view encapsulation, so scope the
rules by a root class and replace `:host`:

```css
/* before (Angular, emulated encapsulation) */      /* after */
:host { min-width: 300px; &.vibrant { … } }         .transfers-menu { min-width: 300px; &.vibrant { … }
.transfer { … }                                         .transfer { … } }
```

```tsx
import './transfersMenu.component.css'
return <div class={['transfers-menu', { vibrant: props.vibrant }]}>…</div>
```

Sass goes with it: `//` comments become `/* */`, variables custom properties, mixins repeated declarations.
In native nesting `&` is `:is(parent)`, so `& + &` matches siblings anywhere under the parent chain, and a rule
nested in a pseudo-element matches nothing. `::ng-deep` disappears (everything is global).

### 1.4 Plugins (NgModule → definePlugin)

```ts
// before
@NgModule({ imports: [...], providers: [
    { provide: SettingsTabProvider, useClass: SSHSettingsTabProvider, multi: true },
], declarations: [...] })
export default class SSHModule { }

// after
import { definePlugin } from 'tabby-core'
export default definePlugin({
    id: 'tabby-ssh',
    imports: [corePlugin, terminalPlugin],        // instead of NgModule imports (de-duplicated by id)
    providers: [
        { provide: SettingsTabProvider, useClass: SSHSettingsTabProvider, multi: true },
    ],
    bootstrap (injector) { … },                    // optional; replaces APP_INITIALIZER / module constructors
})
```

`declarations`, `entryComponents` and `exports` have no equivalent: components are plain imports. Built-in plugins
are listed in `frontend/src/builtins.ts`.

---

## 2. Services and dependency injection

Services keep their shape. Constructor injection works because Vite emits `design:paramtypes`
(legacy decorators + `emitDecoratorMetadata`).

```ts
import { Injectable, Inject, Optional } from 'tabby-core'   // not @angular/core

@Injectable({ providedIn: 'root' })
export class ProfilesService {
    constructor (
        private config: ConfigService,
        @Optional() @Inject(ProfileProvider) private providers: ProfileProvider[] | null,
        @Inject(BOOTSTRAP_DATA) private data: BootstrapData,
    ) { }
}
```

| Angular | tabby-core/di |
|---|---|
| `@Injectable({ providedIn: 'root' })` | same |
| `@Inject(TOKEN)`, `@Optional()`, `@Self()`, `@SkipSelf()`, `@Host()` | same |
| `new InjectionToken<T>('x')`, string tokens (`BOOTSTRAP_DATA`) | same |
| `{ provide, useClass / useValue / useFactory / useExisting, deps, multi }` | same |
| `inject(Token)` (Angular 14+) | same, in constructors/factories and component bodies |
| `Injector`, `injector.get(T)`, `Injector.create({ providers, parent })` | same, plus `getAll(T)` for multi tokens |
| component `providers: [...]` | `<InjectorProvider providers={[...]}>` around the subtree |
| `ngOnDestroy()` on a service | called when its injector is destroyed |

Rules and gotchas:

- **Interface- or union-typed parameters** compile to `Object` in the metadata. They need `@Inject(Token)`;
  without it the container throws `Cannot resolve parameter #i of X`. `foo: Foo | null` also becomes `Object`:
  write `@Optional() foo: Foo`.
- **Multi providers in a child injector shadow the parent's** (Angular semantics). Don't re-provide a multi
  token in `<InjectorProvider providers>` unless you mean to replace the list.
- **Signals in services are fine.** Services are created outside any component owner
  (`runWithOwner(null)`), so a component unmounting never disposes a service's signals or effects.
- **Components get services with `useService(Token)`** in the component body. `inject(Token)` does the same.
  Neither works inside event handlers or `setTimeout`: read the service once in the body and keep the reference.

```tsx
export function ProfileList () {
    const profiles = useService(ProfilesService)
    const providers = useServices(ProfileProvider)   // multi token → array
    const hotkeys = useService(HotkeysService, { optional: true })
    …
}
```

---

## 3. Templates: Pug → JSX

Component functions run **once**. JSX expressions are reactive: `{count()}` re-renders just that text node when
`count` changes. Don't destructure props, and don't read signals outside JSX or effects if you expect updates.

### 3.1 Bindings

| Pug / Angular | Solid TSX |
|---|---|
| `span {{name}}` | `<span>{name()}</span>` (signal) / `{props.name}` (prop) |
| `input([value]='x')` | `<input value={x()} />` |
| `a([attr.href]='url')`, `[attr.aria-label]` | `<a href={url()} />`, `aria-label={…}` (attributes and properties are the same in JSX) |
| `div([class.active]='on')` | `<div class={{ active: on() }} />` |
| `.item([class.active]='on', [ngClass]='cls')` | `<div class={['item', cls(), { active: on() }]} />` (string, array or object) |
| `[style.width.%]='p'`, `[ngStyle]` | `style={{ width: `${p()}%` }}` (kebab-case keys: `'max-height'`) |
| `[innerHTML]='html'` | `innerHTML={html()}` |
| `!{require('../icons/x.svg')}` | `import xIcon from '../icons/x.svg?raw'` + `<span innerHTML={xIcon} />` |
| `(click)='go()'` | `onClick={() => go()}` (delegated) |
| `(click)='go($event)'` | `onClick={e => go(e)}`; `e.currentTarget` is typed |
| `(click)='go(); $event.stopPropagation()'` | `onClick={e => { e.stopPropagation(); go() }}` |
| `(keyup.enter)='ok()'`, `(keydown.esc)` | `onKeyUp={e => e.key === 'Enter' && ok()}`, `onKeyDown={e => e.key === 'Escape' && …}` |
| `(dblclick)`, `(contextmenu)`, `(auxclick)` | `onDblClick`, `onContextMenu`, `onAuxClick` |
| `#input` + `@ViewChild('input')` | `let input!: HTMLInputElement` + `<input ref={input} />` (§4.4) |
| `[disabled]='busy'` | `disabled={busy()}` |

No `classList`, `use:` or `on:` in Solid 2: `class` takes objects and arrays, directives become ref factories (§7),
and listeners other than `onX` go through `ref={listen('event', handler)}` (from tabby-core/ui).

### 3.2 Control flow

```tsx
import { For, Show, Switch, Match } from 'solid-js'
```

```pug
.empty(*ngIf='!items.length') Nothing here
.list(*ngIf='items.length; else loading') …
ng-template(#loading) Loading
```
```tsx
<Show when={items().length} fallback={<div class='empty'>Nothing here</div>}>…</Show>
<Show when={!loading()} fallback={<>Loading</>}>…</Show>
```

`*ngIf='user as u'` → `<Show when={user()}>{u => <b>{u().name}</b>}</Show>`. The child function receives an
**accessor**.

```pug
.item(*ngFor='let item of items; let i = index; trackBy: trackById', (click)='select(item)')
    span {{i + 1}}. {{item.name}}
```
```tsx
<For each={items()}>
    {(item, i) => <div class='item' onClick={() => select(item)}>{i() + 1}. {item.name}</div>}
</For>
```

`For` is keyed by identity by default: `item` is the **value** and `i` is an **accessor**. That replaces
`trackBy` for object lists. For lists of primitives that change in place, use `keyed={false}`; then `item` is an
accessor and `i` a number. `keyed={x => x.id}` keys by a field (trackBy id); `item` is then an accessor.

`[ngSwitch]` → `<Switch fallback={…}><Match when={mode() === 'a'}>…</Match>…</Switch>`.

`ng-container` → `<>…</>`. `ng-content` → `{props.children}`. Named slots → extra JSX props
(`header?: JSX.Element`). `ng-template` + `ngTemplateOutlet` → a function prop returning JSX.

**Early returns don't react.** `if (!props.x) return null` runs once. Use `<Show>`.

### 3.3 Pipes

| Pipe | Replacement |
|---|---|
| `{{'Text'|translate}}`, `span(translate) Text` | `{t('Text')}` with `const t = useTranslate()` (§9) |
| `{{x|async}}` | `const x = useObservable(x$, initial)` then `{x()}` (§8) |
| `{{size|filesize}}` | `formatFileSize(size)` (same output as ngx-filesize: `2.05 kB`) |
| `{{d|tabbyDate}}`, `{{d|date:…}}` | `formatDate(d, locale, Intl options)` |
| `{{x|json}}` | `JSON.stringify(x)` |
| custom `@Pipe` | a plain function |

### 3.4 Components in components

`app-foo([bar]='x', (changed)='y($event)')` → `<Foo bar={x()} onChanged={v => y(v)} />`.
Dynamic components (`ComponentFactoryResolver`, `ngComponentOutlet`) → `const Tab = dynamic(() => tab().component)`
(from `@solidjs/web`; it returns a component that follows the accessor) and `<Tab {...props} />`.

---

## 4. The component class

### 4.1 Inputs and outputs

```ts
@Input() value: string
@Input() password = false
@Output() valueChange = new EventEmitter<string>()      // [(value)] two-way binding
@Output() closed = new EventEmitter<void>()
```
```tsx
export interface FooProps {
    value: string
    password?: boolean
    onValueChange?: (value: string) => void
    onClosed?: () => void
}
export function Foo (props: FooProps) {
    const password = () => props.password ?? false        // defaults: derive, don't mutate props
    …props.onValueChange?.(next)                           // emit
}
```

- Never destructure `props` (`function Foo ({ value })` loses reactivity). Read `props.value` where it's used.
- Defaults for many props: `const p = merge({ size: 'md' }, props)` (`merge`/`omit` replace `mergeProps`/`splitProps`).
- `[(x)]` two-way binding → `x` + `onXChange`. The parent owns the state:
  `<TransfersMenu transfers={list()} onTransfersChange={setList} />`.
- Inputs that seed local state (`ngOnInit` copies an input into a field) → read once with `untrack`:
  `const [value, setValue] = createSignal(untrack(() => props.value ?? ''))`.
- Inputs set imperatively (`modalRef.componentInstance.prompt = …`) → props passed to `modals.open(C, props)`.

### 4.2 State

| Angular field | Solid |
|---|---|
| `count = 0` changed by methods | `const [count, setCount] = createSignal(0)` |
| object/array edited in place | `const [state, setState] = createStore({ … })`, `setState(s => { s.items.push(x) })` |
| getter `get total () { … }` | `const total = () => …` (cheap) or `createMemo(() => …)` (expensive, many readers) |
| method | function in the component body |
| `this.x` everywhere | closures; no `this` |

**Solid 2 store setters take a draft and are not applied to the original object.** `createStore(obj)` does not
mutate `obj` when you write (unlike Solid 1). Read the current plain value with `snapshot(store)`:

```ts
const [profile, setProfile] = createStore(structuredClone(original))
setProfile(p => { p.options.inputMode = 'readline' })
config.save(snapshot(profile))   // `original` is unchanged
```

So the Angular pattern of **mutating an `@Input` object** (`this.options.inputMode = mode`, `[(ngModel)]='profile.name'`)
becomes "parent passes the store slice to read and an updater to write" (example 2):

```tsx
export interface StreamProcessingSettingsProps {
    options: StreamProcessingOptions                                    // read
    update: (fn: (draft: StreamProcessingOptions) => void) => void      // write
}
// parent
<StreamProcessingSettings options={profile.options} update={fn => setProfile(p => fn(p.options))} />
// child
onSelect={key => props.update(o => { o.inputMode = key })}
```

**Writes are staged.** After `setX(1)`, `x()` still returns the old value until the batch flushes (a microtask, or
`flush()`). Code like `setValue(v); ok()` where `ok` reads `value()` sees the old value: pass `v` along or
compute from the event. In a browser, separate events (`input` then `keyup`) are separate tasks, so this only bites
inside a single handler and in tests (§11).

### 4.3 Lifecycle

| Angular | Solid 2 |
|---|---|
| constructor | component body |
| `ngOnInit` | component body (props are already there) |
| `ngAfterViewInit`, `ngAfterContentInit` | `onSettled(() => …)` (DOM attached, first render done) |
| `ngOnChanges` / reacting to an input | `createEffect(() => props.x, x => { … })` (§4.5) |
| `ngOnDestroy` | `onCleanup(() => …)` |
| `ChangeDetectorRef.detectChanges()` / `markForCheck()` | delete; signals update the DOM. `flush()` only at imperative edges (measuring the DOM right after a write) |
| `NgZone.run` / `runOutsideAngular` | delete |
| `setTimeout(() => this.input.nativeElement.focus())` | `ref={autofocus}` (§7) |

`onMount` is gone; use `onSettled`. It may return a cleanup function.

### 4.4 ViewChild and element refs

```ts
@ViewChild('input') input: ElementRef
ngAfterViewInit () { this.input.nativeElement.select() }
```
```tsx
let input!: HTMLInputElement
onSettled(() => input.select())
return <input ref={input} />
```

A ref can also be a function, `ref={el => …}`, or an array of them: `ref={[autofocus, tooltip(() => t('Hi'))]}`.
For `@ViewChild(ChildComponent)` (calling methods on a child), give the child an `api` callback prop:
`<Child api={a => childApi = a} />`.

### 4.5 Effects

Solid 2 splits effects into a **tracking** function and a **side-effect** function:

```ts
// ngOnChanges(changes) { if (changes.profile) this.loadIcon(this.profile) }
createEffect(
    () => props.profile,                 // tracked: reruns when it changes
    profile => {                         // untracked side effect
        loadIcon(profile)
        return () => cancelLoad()        // optional cleanup before the next run / on dispose
    },
)
```

Don't write signals in the tracking half. Prefer derived values (`createMemo`, plain functions) over effects that
copy one signal into another.

### 4.6 Mutable objects and change detection

Angular re-rendered after every event and timer (zone.js), so templates could read plain mutable objects
(`transfer.getCompletedBytes()`, `tab.title`, `session.open`). Solid only updates what reads signals. Options, best first:

1. The object exposes an observable or signal → `useObservable(obj.changed$, …)` or read the signal.
2. Add one to the object when you port it (preferred for services and models).
3. Poll: `const tick = useTicker(250)` and read `tick()` in the expression. Example 3 does this for
   `FileTransfer` progress: `style={{ width: `${(tick(), progress(transfer))}%` }}`.
4. Bump a version signal after the mutating call you control: `transfer.cancel(); bump()`.

### 4.7 HostBinding / HostListener

The component has no host element. Put host bindings on the root element:

```ts
@HostBinding('class.vibrant') get isVibrant () { return this.config.store.appearance.vibrancy }
@HostListener('mouseenter') onEnter () { … }
@HostListener('document:keydown', ['$event']) onKey (e) { … }
```
```tsx
return <div class={['transfers-menu', { vibrant: vibrant() }]} onMouseEnter={onEnter}>
// global listeners: register in the body and clean up
const onKey = (e: KeyboardEvent) => { … }
document.addEventListener('keydown', onKey)
onCleanup(() => document.removeEventListener('keydown', onKey))
```

The root element now carries the old selector's styles: add the class that replaced `:host` (§1.3). Where CSS
targeted the tag (`tab-header { … }`), add that tag name as a class.

---

## 5. Forms

| Angular | Solid |
|---|---|
| `input([(ngModel)]='name')` | `<input value={name()} onInput={e => setName(e.currentTarget.value)} />` |
| `input(type='number', [(ngModel)]='port')` | `value={port()} onInput={e => setPort(e.currentTarget.valueAsNumber)}` |
| `checkbox([(ngModel)]='x', text='Remember')` | `<Checkbox checked={x()} onChange={setX} text='Remember' />` |
| `toggle([(ngModel)]='x')` | `<Toggle checked={x()} onChange={setX} />` |
| `select([(ngModel)]='m') option([ngValue]='o.key', *ngFor=…)` | see below |
| `color-picker([(model)]='c')` | `<ColorPicker value={c()} onChange={setC} />` |
| `(ngModelChange)='save()'` | call `save()` in the change handler |
| `ngModel` on a config field: `[(ngModel)]='config.store.terminal.fontSize', (ngModelChange)='config.save()'` | `value={…}` + `onInput={e => { update(…); config.save() }}` (ConfigService's port decides the store API) |
| template-driven validation (`required`, `#f='ngForm'`) | native attributes plus a derived `const valid = () => …`; `disabled={!valid()}` |

Don't render a raw `<select>`: use `Select` (`options`, `value`, `onChange`, any value type) or `NativeSelect`, which
keeps the `<select>` API below but draws a SolidUI Select over a hidden native one (`plugins/tabby-core/src/ui/solidui/select.tsx`).

`<select>` with non-string values (`null`, objects): DOM option values are strings, so select by index (example 2):

```tsx
<NativeSelect onChange={e => props.onChange(MODES[e.currentTarget.selectedIndex].key)}>
    <For each={MODES}>{mode => <option selected={mode.key === props.value}>{t(mode.name)}</option>}</For>
</NativeSelect>
```

Controlled inputs: Solid sets the `value` property when the signal changes. Typing doesn't reset it, so no
`ngModelOptions`-style workarounds are needed.

---

## 6. Overlays and widgets (ng-bootstrap → tabby-core/ui)

### 6.1 Modals (`NgbModal` → `ModalService`)

```ts
// before
const modal = this.ngbModal.open(PromptModalComponent, { backdrop: 'static' })
modal.componentInstance.prompt = 'Password'
modal.componentInstance.password = true
const result = await modal.result.catch(() => null)
```
```ts
// after
const modals = useService(ModalService)          // or constructor-inject ModalService in a service
const result = await modals.open(PromptModal, { prompt: 'Password', password: true }, { backdrop: 'static' })
    .result.catch(() => null)
```

Inside the modal, `NgbActiveModal` → `useActiveModal<Result>()` with `close(value)`, `dismiss(reason)`.
Render `ModalHeader` (with `ModalTitle`), `ModalBody` and `ModalFooter` as the component's top-level elements; the
host provides the dialog frame (`.tabby-modal > .tabby-modal-dialog > .tabby-modal-content`).

| NgbModalOptions | ModalOptions |
|---|---|
| `size: 'sm' / 'lg' / 'xl'` | same |
| `backdrop: true / false / 'static'` | same (`'static'`: clicking outside doesn't dismiss) |
| `keyboard: false` | same (Escape doesn't dismiss) |
| `centered`, `scrollable`, `fullscreen`, `windowClass`, `modalDialogClass`, `backdropClass` | same |
| `beforeDismiss` | same (return `false` or a Promise of `false` to keep the modal open) |
| `injector` | `injector`, or `providers: [...]` for a child injector |
| `modalRef.componentInstance.x = …` | props |
| `modalRef.closed` / `dismissed` observables | `ref.result` (resolves on close, rejects on dismiss); `ref.closed` is a boolean |

Escape and backdrop clicks **dismiss** (the result promise rejects with `ModalDismissReasons.Esc` /
`BackdropClick`), as with ng-bootstrap. Always `.catch()` when the caller doesn't care. Focus moves into the modal,
is trapped, and returns to the opener on close. Only the topmost modal reacts to Escape.
`modals.dismissAll()`, `modals.hasOpenModals()` exist. `<ModalHost />` is rendered once by the app shell.
A modal that should ask first (unsaved edits) registers `useActiveModal().guardDismiss(fn)`, which Escape and
backdrop clicks run after `beforeDismiss`; a `ConfirmDialog` it shows needs `inline`.

### 6.2 Dropdown (`ngbDropdown`)

```pug
div(ngbDropdown, placement='bottom-end')
    button.btn.btn-link(ngbDropdownToggle) Menu
    div(ngbDropdownMenu)
        a.dropdown-item(*ngFor='let x of items', (click)='pick(x)') {{x.name}}
        .dropdown-divider
```
```tsx
<Dropdown placement='bottom-end'>
    <Dropdown.Toggle class='btn btn-link' caret>Menu</Dropdown.Toggle>
    <Dropdown.Menu>
        <For each={items()}>{x => <Dropdown.Item onSelect={() => pick(x)}>{x.name}</Dropdown.Item>}</For>
        <Dropdown.Divider />
    </Dropdown.Menu>
</Dropdown>
```

`Dropdown` renders no element; wrap it if the old `div(ngbDropdown)` carried classes. `Dropdown.Item` takes
`active`, `disabled`, `keepOpen`, `class`. The menu renders in a portal (pass `inline` to keep it in place).
Keyboard navigation and focus return are built in (Kobalte).

### 6.3 Tabs (`ngbNav`)

```tsx
<Nav value={tab()} onChange={setTab}>
    <Nav.List class='nav-tabs'>
        <Nav.Link value='general'>{t('General')}</Nav.Link>
        <Nav.Link value='advanced'>{t('Advanced')}</Nav.Link>
    </Nav.List>
    <div class='tab-content'>
        <Nav.Content value='general'>…</Nav.Content>
        <Nav.Content value='advanced' keepMounted>…</Nav.Content>   {/* ngbNav destroyOnHide=false */}
    </div>
</Nav>
```

### 6.4 Tooltip (`ngbTooltip`)

`label([ngbTooltip]='name', placement='bottom')` → `<label ref={tooltip(() => name(), { placement: 'bottom' })}>`.
The content may be a string or an accessor (reactive). Default open delay is 750 ms, like before.

### 6.5 Typeahead (`ngbTypeahead`)

```tsx
<Typeahead
    value={query()} onChange={setQuery}
    search={term => profiles.filter(p => p.name.includes(term))}    // sync, Promise, no RxJS needed
    resultFormatter={p => p.name}
    onSelectItem={p => launch(p)}
    openOnFocus                                                      // replaces alwaysVisibleTypeahead
/>
```

### 6.6 Accordion, toggle, checkbox, color picker, toasts

- `ngb-accordion` / `ngbAccordion` → `<Accordion>`, `<Accordion.Item value>`, `<Accordion.Header>`, `<Accordion.Body>`
  (`multiple`, `collapsible`, `keepMounted` on the item).
- `toggle`, `checkbox`, `color-picker` (tabby-core / tabby-terminal) → `Toggle`, `Checkbox`, `ColorPicker`.
- `ngb-progressbar([type]='t', [value]='v')` → `<Progress value={v} barClass='tw:bg-success' />`.
- `NotificationsService.notice/info/error` keep their API (solid-sonner underneath). `<Toaster />` is in the app shell.

---

## 7. Directives → ref factories

Solid 2 has no `use:` directives. A directive becomes a function that returns a ref callback; pass several as
an array: `ref={[autofocus, tooltip('Hi')]}`. Ref factories may call `onCleanup` and create effects.

| Angular | Solid |
|---|---|
| `input(autofocus)` | `<input ref={autofocus} />` or `ref={autofocus({ select: true, when: () => open() })}` |
| `alwaysVisibleTypeahead` | `<Typeahead openOnFocus>` or `ref={alwaysVisibleTypeahead}` |
| `[fastHtmlBind]='html'` | `ref={fastHtmlBind(() => html(), url => platform.openExternal(url))}` |
| `dropZone, (transfer)='onTransfer($event)'` | `ref={dropZone({ startUpload: () => platform.startUploadFromDragEvent(…), onTransfer })}` |
| `infiniteScroll, (scrolled)='more()'` | `ref={infiniteScroll(() => more(), { distance: 2, throttle: 150 })}` |
| `cdkDropList` / `cdkDrag` / `cdkDropListGroup` | `dropList(...)` / `draggable(...)` (below) |
| custom attribute directive | `export const myDirective = (opts) => (el: HTMLElement) => { …; onCleanup(…) }` |

The ref factories take the services they need as parameters (`openExternal`, `startUpload`) instead of injecting
them, so they work outside components too.

### 7.1 Drag and drop (Angular CDK → `dropList` / `draggable`)

```pug
.tabs(cdkDropList, cdkDropListOrientation='horizontal', (cdkDropListDropped)='onDrop($event)')
    tab-header(*ngFor='let tab of tabs', cdkDrag, [cdkDragData]='tab', (cdkDragStarted)='start()')
```
```tsx
const [state, setState] = createStore({ tabs: initialTabs })

<div class='tabs' ref={dropList({ orientation: 'horizontal', group: 'tabs', onDrop: e => {
    setState(s => { moveItemInArray(s.tabs, e.previousIndex, e.currentIndex) })
} })}>
    <For each={state.tabs}>{tab =>
        <div class='tab-header' ref={draggable({ data: tab, onDragStart: start })}>…</div>
    }</For>
</div>
```

- `DropEvent` mirrors `CdkDragDrop` with shorter names: `item` (= `item.data`), `previousIndex`, `currentIndex`,
  `list` (= `container`, with `.data` and `.element`), `previousList` (= `previousContainer`),
  `isPointerOverContainer`.
- `group` replaces `cdkDropListConnectedTo` / `cdkDropListGroup`; `enterPredicate`, `sortable`, `disabled`,
  `handle`, `previewClass` as in CDK. `dragState()` is a signal with the drag in progress (for drop targets that
  appear only while dragging, such as split-pane drop zones).
- Helpers `moveItemInArray`, `transferArrayItem`, `copyArrayItem` have CDK semantics (they mutate the array:
  call them inside a store draft).
- CSS classes: `dnd-dragging` on `<body>`, `dnd-placeholder` on the source, `dnd-preview` on the floating copy,
  and the list's `overClass` (default `dnd-over`). Replace `.cdk-drag-*` selectors with these.

---

## 8. RxJS

Services keep RxJS. Components bridge it:

```ts
const status = useObservable(session.status$, 'connecting')    // initial value: never suspends
const tabs = useObservable(() => app.tabsChanged$(props.id), [])  // function: switches source reactively
useSubscription(config.changed$, () => refresh())                 // side effects for the component's lifetime
```

- Both unsubscribe when the component unmounts; no `ngOnDestroy` + `takeUntil(this.destroy$)`.
- `useObservable` is built on Solid 2 `from()`, which is an AsyncIterable: emissions reach the accessor on a
  **microtask**, not synchronously inside `next()`. A `BehaviorSubject`'s current value is available right away.
- Without an initial value the read is pending until the first emission (wrap the reader in `<Loading>`).
- Services that only need a value inside an event handler can keep calling `subscribe`/`firstValueFrom`.

---

## 9. Translations

```pug
h3(translate) Settings
.description(translate='Connect to {host}', [translateParams]='{host: h}')
button([title]='"Close"|translate')
```
```tsx
const t = useTranslate()
<h3>{t('Settings')}</h3>
<div class='description'>{t('Connect to {host}', { host: h() })}</div>
<button title={t('Close')} />
```

- Keys are the English source strings, values are ICU messages (`{count, plural, one {# tab} other {# tabs}}`),
  the same `locale/*.po` files as before. Missing keys fall back to `en-US.po`, then to the key itself.
- `t()` is reactive: switching the language re-renders. In services, `translate.instant(key, params)` (same API).
- `_('Text')` (from `tabby-core`) marks strings defined outside `t()` calls (lists of options, as in example 2),
  then `t(mode.name)` translates them at render time.
- `scripts/i18n-extract.mjs` extracts `t('…')`, `_('…')` and `translate.instant('…')` from `.ts` and `.tsx`:
  **the first argument must be a string literal**. Name the function `t`.

---

## 10. Solid 2 cheat sheet

- `createSignal`, `createMemo`, `createStore`, `createEffect(track, effect)`, `onSettled`, `onCleanup`,
  `untrack`, `flush`, `snapshot`, `merge`, `omit`: from `solid-js`.
- `render`, `Portal`, `dynamic`, the `JSX` type: from `@solidjs/web`.
- Context: `const Ctx = createContext(default)`, `<Ctx value={v}>…</Ctx>` (no `.Provider`), `useContext(Ctx)`.
- No `classList`, `use:`, `on:`, `onMount`, `mergeProps`, `splitProps`, `<Index>`, `batch`.
- Writes are staged and flushed in a microtask. `flush()` forces it (tests, measuring layout right after a write).
- `For` children get `(item, indexAccessor)` (keyed, the default) or `(itemAccessor, index)` (`keyed={false}`).
- `Show` with a function child gets an accessor: `{v => v().name}`.
- Async: `<Loading fallback>` replaces `Suspense`, `<Errored fallback>` replaces `ErrorBoundary`.
- Props are reactive getters: reading `props.x` in JSX or effects tracks it; reading it in the body doesn't.

---

## 11. Testing

Run from the root: `bun run test:frontend` (all) or `bun run test:frontend widgets`. Tests live beside the code
as `*.test.ts(x)` in any `plugins/tabby-*/src` and in `frontend/src`, and import from `vitest`, which `bun test`
provides itself.

```tsx
import { mount, settle, keydown } from '../ui/test-utils'      // plugins/tabby-core/src/ui/test-utils.tsx

const { container, injector, dispose } = mount(() => <TransfersMenu … />, [
    { provide: PlatformService, useValue: platformStub },     // providers for a fresh root injector
])
```

- **`flush()` after writes** before asserting on the DOM: `setX(1); flush(); expect(…)`.
- **`await settle(ms)`** = flush, wait, flush. Use it after anything that renders asynchronously: modals and menus
  (`settle(10)`), observables (`settle()`), timers. Kobalte's presence (Tabs/Accordion content leaving) needs
  `await settle(20); await settle()`.
- **Staged writes inside one synthetic event sequence:** dispatching `input` and then `keyup` synchronously means the
  `keyup` handler reads the old signal value. Call `flush()` between them (example 1's test does).
- **Keyboard:** use `keydown(target, key)`, which also sends `keyup` (Kobalte's Escape handling ignores a second
  keydown without a keyup in between).
- **Clicks on Kobalte triggers** need `pointerdown`/`pointerup` + `click` (see `click()` in
  `plugins/tabby-core/src/ui/widgets.test.tsx`).
- **Layout:** jsdom has none. Mock `getBoundingClientRect`, `clientHeight` etc. where needed (dnd.test.tsx).
- **Import the Solid file explicitly** (`./x.component.tsx`) or the test loads the Angular one.
- **Solid libraries are inlined** (`test.server.deps.inline` in frontend/vite.config.ts). Without that Node loads
  their server builds and Kobalte's focus trap and Escape handling silently do nothing. Add new Solid-ecosystem
  packages to that list.

---

## 12. Worked examples

### 12.1 PromptModal (modal, ngModel, ViewChild, ngIf)

```ts
// promptModal.component.ts (Angular)
export class PromptModalComponent {
    @Input() value: string
    @Input() prompt: string|undefined
    @Input() password: boolean
    @Input() remember: boolean
    @Input() showRememberCheckbox: boolean
    @ViewChild('input') input: ElementRef
    constructor (private modalInstance: NgbActiveModal) { }
    ngOnInit () { setTimeout(() => this.input.nativeElement.focus()) }
    ok () { this.modalInstance.close({ value: this.value, remember: this.remember }) }
    cancel () { this.modalInstance.close(null) }
}
```
```pug
.modal-body
    input.form-control([type]='password ? "password" : "text"', autofocus, [(ngModel)]='value', #input,
        [placeholder]='prompt', (keyup.enter)='ok()', (keyup.esc)='cancel()')
    .d-flex.align-items-start.mt-2
        checkbox(*ngIf='showRememberCheckbox', [(ngModel)]='remember', text='Remember')
        button.btn.btn-primary.ms-auto((click)='ok()') OK
```
```tsx
// promptModal.component.tsx (Solid)
export function PromptModal (props: PromptModalProps) {
    const modal = useActiveModal<PromptResult | null>()                         // NgbActiveModal
    const [value, setValue] = createSignal(untrack(() => props.value ?? ''))     // [(ngModel)] seeded from @Input
    const [remember, setRemember] = createSignal(untrack(() => props.remember ?? false))
    const ok = () => modal.close({ value: value(), remember: remember() })
    const cancel = () => modal.close(null)

    return <div class='modal-body'>
        <input class='form-control' type={props.password ? 'password' : 'text'}
            ref={autofocus}                                                       // @ViewChild + focus in ngOnInit
            value={value()} onInput={e => setValue(e.currentTarget.value)}
            placeholder={props.prompt}
            onKeyUp={e => { if (e.key === 'Enter') ok() }}
            onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() } }} />
        <div class='d-flex align-items-start mt-2'>
            <Show when={props.showRememberCheckbox}>
                <Checkbox checked={remember()} onChange={setRemember} text='Remember' />
            </Show>
            <button class='btn btn-primary ms-auto' onClick={ok}>OK</button>
        </div>
    </div>
}
```

Notes: Escape is handled on `keydown` and stopped there, so the input's "cancel = resolve with null" wins over the
modal's own Escape dismissal. Callers change from `componentInstance` assignments to props.

### 12.2 StreamProcessingSettings (settings form)

What changed (full file: `plugins/tabby-terminal/src/components/streamProcessingSettings.component.tsx`):

- The option lists move out of the class into module constants, still wrapped in `_()` for extraction.
- `div(ngbDropdown)` with `a(*ngFor, ngbDropdownItem)` → a small `ModeDropdown` component with `<Dropdown>` +
  `<For>`. `{{mode.name|translate}}` → `t(mode.name)`.
- `select([(ngModel)]) option([ngValue]=null…)` → `NewlineSelect`, selecting by index (§5).
- `@Input() options` that the Angular component **mutated** → `options` + `update(draft => …)` props (§4.2). The
  test shows the parent wiring with `createStore` and checks the result with `snapshot`.
- Helper components are defined at module level (not inside another component) and call `useTranslate()` themselves.

### 12.3 TransfersMenu (lists of mutable objects)

What changed (full file: `plugins/tabby-core/src/components/transfersMenu.component.tsx`):

- `@Input() transfers` + `@Output() transfersChange` (`[(transfers)]`) → `transfers` + `onTransfersChange`. Removing
  items emits a new array instead of reassigning the input.
- `@HostBinding('class.vibrant')` → `class={['transfers-menu', { vibrant: props.vibrant }]}` on the root, with
  `:host` replaced by `.transfers-menu` in `transfersMenu.component.css`.
- `!{require('../icons/times.svg')}` → `import timesIcon from '../icons/times.svg?raw'` and `innerHTML`.
- `[ngbTooltip]='transfer.getName()'` → `ref={tooltip(() => transfer.getName())}`.
- `ngb-progressbar` → `<Progress>` with a `barClass` per state.
- `{{transfer.getSize()|filesize}}` → `formatFileSize(transfer.getSize())`.
- `FileTransfer` objects mutate themselves; progress, status and speed are read through `useTicker(250)` (§4.6).
- `this.platform.showMessageBox(…)` and `translate.instant(…)` are unchanged apart from `useService`.
