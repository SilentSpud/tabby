# Translating Tabby

Translations live in this repository and are changed with ordinary pull requests. There is no
external translation service.

Tabby has two sets of text:

| What | Files | Format | Placeholders |
|---|---|---|---|
| The UI (everything inside the window) | `locale/<lang>.po`, template `locale/app.pot` | gettext | ICU MessageFormat: `{name}` |
| Native text: macOS menu, tray menu, `tabby --help`, startup errors, docking screen names | `src-tauri/locales/<lang>.yml` | [rust-i18n](https://github.com/longbridge/rust-i18n) YAML | `%{name}` |

In both, the key is the English text. A string without a translation is shown in English.

Language codes are the same everywhere: `af-ZA id-ID cs-CZ da-DK de-DE en-GB en-US es-ES fr-FR
hr-HR it-IT pl-PL pt-PT pt-BR sv-SE tr-TR bg-BG ru-RU sr-SP uk-UA ja-JP ko-KR zh-CN zh-TW`.

## Which language is used

Settings → Application settings → Language (`language` in `config.yaml`). "Automatic" (`null`)
picks the first of the system's preferred languages that Tabby has, else English (US). The native
side follows the same setting and switches as soon as it is saved; before the config is read (for
`tabby --help` and a config that can't be read) it uses the system language (`LANGUAGE`, `LC_ALL`,
`LC_MESSAGES`, `LANG` on Linux, the OS language list on Windows and macOS). The native side also
maps a region Tabby lacks to one it has (`de-AT` → `de-DE`, `zh-Hant` → `zh-TW`); the UI only takes
exact matches.

## Translating the UI (`locale/*.po`)

Open `locale/<lang>.po` in a text editor or a PO editor (Poedit, Lokalize, GNOME Translation
Editor) and fill in `msgstr`:

```po
#: tabby-core/src/components/transfersMenu.component.tsx:59
msgid "Abort all"
msgstr "Alles abbrechen"
```

- Leave `msgstr ""` for strings you don't translate; they fall back to English.
- `#, fuzzy` entries are still used as they are, so check or clear them before committing.
- Entries with `msgctxt` are the same English text used in different places.
- Keep the file UTF-8. `msgfmt -c --statistics locale/<lang>.po` checks the syntax and counts
  what is left.

### ICU placeholders

UI strings are [ICU MessageFormat](https://unicode-org.github.io/icu/userguide/format_parse/messages/)
messages, formatted with `intl-messageformat`:

- `{name}` is replaced by a value. Keep the name exactly as it is and move it where your language
  needs it: `"{name} copy"` → `"Kopie von {name}"`.
- Plurals pick a form by number; `#` is the number. Translate the text inside each branch and add
  the categories your language uses (`zero`, `one`, `two`, `few`, `many`, `other`; `other` is
  required):
  ```
  {count, plural, one {# profile selected} other {# profiles selected}}
  {count, plural, one {# profil vybrán} few {# profily vybrány} other {# profilů vybráno}}
  ```
  Don't translate `count`, `plural`, `one`, `other` themselves.
- `select` works the same way with words: `{kind, select, file {…} other {…}}`.
- To show a literal `{` or `}`, quote it with apostrophes: `'{'`. An apostrophe followed by `{`,
  `}` (or `#` inside a plural) starts quoted text and `''` prints one apostrophe; any other
  apostrophe is printed as is.
- Some strings contain HTML (`<strong>{name}</strong>`): keep the tags.
- Keys like `id.tab-width.dynamic` are not English text: translate the meaning ("Dynamic"); their
  English text is in `locale/en-US.po`.

### When the source strings change

Developers mark strings with `t('...')` in components, `translate.instant('...')` in services and
`_('...')` for strings translated later. After changing them:

```sh
bun run i18n:extract   # sources → locale/app.pot
bun run i18n:update    # app.pot → every locale/<lang>.po (or: bun run i18n:update de-DE fr-FR)
```

`i18n:update` runs gettext's `msgmerge` (install `gettext` from your package manager; on Windows
use MSYS2, WSL or `winget install mlocati.GetText`). New strings arrive with an empty `msgstr`;
strings that left the code are kept at the end of the file as `#~` comments so a returning string
can be restored. Fuzzy matching is off, so no guessed translation is ever shown. `en-US.po` is
not merged: it only holds the English text of `id.*` keys.

## Translating native text (`src-tauri/locales/*.yml`)

Every file lists all keys. A translated key is a normal line; a key without translation is
commented out:

```yaml
_version: 1

# macOS application menu
"Quit": "Beenden"
# "Preferences":
```

To translate, remove the `# ` and add the text after the colon, in double quotes. Never leave an
empty value (`""`): comment the line out instead. `%{name}` placeholders must stay as they are
(`"Display %{number}": "Bildschirm %{number}"`). These strings have no plural forms.

`src-tauri/locales/en-US.yml` is the list of keys: a new native string is added there (mapping
to itself) and as a commented-out line to every other file. `cargo test -p tabby-app i18n` checks
that every key used in the code is in en-US.yml, that the other files only use those keys, that no
value is empty and that placeholders match.

## Adding a language

1. Add the code and the language's own name to `ALL_LANGUAGES` in `tabby-core/src/ui/i18n.ts`
   (the order there is the order of the settings menu).
2. Create the UI catalogue from the template:
   `msginit --no-translator --locale=nl_NL --input=locale/app.pot --output-file=locale/nl-NL.po`
   (or copy `app.pot` and set the `Language:` and `Plural-Forms:` headers by hand).
3. Copy `src-tauri/locales/en-US.yml` to `src-tauri/locales/nl-NL.yml`, comment out every key and
   translate what you can.
4. Add the code to `LANGUAGES` in `src-tauri/src/i18n.rs` and, if the bare language tag (`nl`)
   should pick a particular region, to `match_language` there.
5. Run the checks below.

## Testing a translation

- `bun run dev`, then pick the language in Settings → Application settings → Language. The UI
  switches at once. Vite picks up a saved `.po` file (reload the window if the text stays the
  same); a saved `src-tauri/locales/*.yml` file makes `tauri dev` rebuild and restart the app.
- Native text: the application menu on macOS, the tray menu on Windows (shown while a window is
  hidden). For the help text, `LANG=de_DE.UTF-8 cargo run -p tabby-app -- --help` (or
  `LANG=de_DE.UTF-8 tabby --help` with a built binary); `--help` doesn't read the config, so it
  follows the system language.
- `bun run test:frontend` loads every `.po` file; `cargo test -p tabby-app i18n` checks the YAML
  files; `msgfmt -c locale/<lang>.po` checks the catalogue syntax.
