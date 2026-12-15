# Highlighting rules

Settings > Highlighting colours parts of terminal output. The colours are xterm.js decorations, so the output
itself, what a selection copies and the program's own colours stay as they were. Where rules overlap, the one
higher in the list wins.

## Where the rules are kept

The rules live in `highlighting.yaml` in the config folder, next to `config.yaml` (the settings show the full
path). Whether highlighting is on, and whether it applies to full-screen apps, stay in `config.yaml`.

- Rules that an older version kept in `config.yaml` (`terminal.highlight.rules`) move to the file on the first
  start. The config only drops them once the file is written and reads back; rules already in the file stay, and
  exact duplicates are skipped. The same happens if a restored or synced config brings rules back later.
- The file is re-read when a Tabby window gets focus, so a hand edit or a replaced file takes effect then.
- A file that isn't valid YAML is left alone, and the settings refuse to save until it is fixed. A single invalid
  rule is skipped and written back unchanged.
- Tabby Web and the browser build have no config folder: there the rules stay in the config, as before.
- Config sync carries the file's rules under a `highlighting` key of the synced document (encrypted with the vault
  when the config is), and a download replaces the local file with them when another machine changed them
  ([per-setting sync](config-sync.md)). Settings → Config sync → Advanced →
  Sync highlighting rules turns that off.

## Sharing rules

**Export** saves the selected rules (tick the box at the start of a row), or all of them, as a
`highlighting.yaml`. **Import** reads such a file, or JSON with the same structure, and adds its rules to the list.
Rules with the same pattern and options as an existing one are duplicates: you choose to skip them or to replace
the existing ones (taking the imported colours and profiles). Invalid rules are skipped and listed with the
reason. An exported file can also replace `highlighting.yaml` as it is.

```yaml
version: 1
rules:
  - pattern: \b(?:ERROR|FATAL)\b
    regex: true
    caseSensitive: true
    foreground: '#ffffff'
    background: '#c62828'
  - pattern: deprecated
    background: '#f9a825'
    profiles: [ssh:custom:1d0c5f1e]   # only for these profile IDs
    enabled: false
```

A list of rules without the `version`/`rules` mapping is accepted too.

## Table rules

A table rule colours cells of one column of a table, picked by a regular expression on the column's header.
Its conditions are tried in order and the first that holds styles the cell:

| `op` | Holds when |
| --- | --- |
| `regex` | the cell's text matches `pattern` |
| `>`, `>=`, `<`, `<=` | the first number in the cell compares with `value` |
| `between` | the first number is from `value` to `max`, both included |

The number is the first one in the cell: `86 C` is 86, `1,200 RPM` 1200, `-3.5 dB` -3.5. A cell without one
(`N/A`) only matches `regex` conditions. Put the stricter condition first: `> 80` before `> 65`.

```yaml
  - type: table
    column: ^temp            # case-insensitive unless caseSensitive: true
    conditions:
      - { op: '>', value: 80, foreground: '#ffffff', background: '#c62828' }
      - { op: '>', value: 65, background: '#f9a825' }
  - type: table
    column: fan
    conditions:
      - { op: regex, pattern: '^0 RPM$', background: '#c62828' }
      - { op: between, value: 1, max: 2000, background: '#f9a825' }
```

Tables are recognised in three shapes:

```
+-----+--------+------+        Bay  Serial Number  Temp         PID TTY      TIME CMD
| Bay | Serial | Temp |        ---  -------------  -----          1 ?    00:00:02 systemd
+-----+--------+------+        1    CZ28470A1B     58 C
| 1   | CZ2847 | 58 C |
+-----+--------+------+
```

- **Box tables**: `+---+` or box-drawing borders with `| a | b |` rows, and Markdown tables (`| a | b |` over
  `|---|---|`).
- **Dashed tables**: a header over a line of dashes (`-----  ----`, one group per column, or one long run).
- **Aligned columns** with no separator, like `ps`, `df` or `free`. As any line could be such a header, a line
  only starts a table when a table rule's column matches one of its words, or a run of words separated by single
  spaces (`Serial Number`).

A table ends at a blank line, a shell prompt (`user@host…`, `PS C:\…>`) or a line that doesn't fit its
columns. Rows are matched against the header up to 256 lines above them, so a long table stays coloured after
its header scrolls out of view.
