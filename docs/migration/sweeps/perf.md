# Perf sweep

Branch `migration/ws-sweep-perf`, based on `origin/migration/tauri-solid` (08199d6a), with the
security and refactor sweeps merged in (bd53b870).

## How it was measured

- **Real app:** `frontend/src/perfProbe.ts` (`TABBY_PERF_PROBE=<file>`, registered in
  `frontend/src/probes.ts`), run headless by `frontend/scripts/perfProbe.sh [report.json]`
  (`TABBY_BIN`, `TABBY_PERF_RENDERER=xterm|xterm-webgl`, `TABBY_PERF_PROBE_{BYTES,TABS,ECHO}`,
  `TABBY_PERF_PROBE_STARTUP_ONLY=1`). It reports:
  - startup: `tabby:entry`, `tabby:platform`, `tabby:plugins`, `tabby:mounted`,
    `tabby:first-frame` marks (set in `frontend/src/entry.tsx`), first contentful paint, time to a
    shell prompt; the script adds "ms since process launch";
  - echo: keystroke (`sendInput`) to xterm having parsed the echo, 30 keys into `cat`;
  - throughput through PTY + IPC + middleware + xterm: `seq 1 1000000` (6.9 MB of short lines),
    `yes | head -c 16M` (line feeds), `base64 -w 0` of 12 MB (long lines), with the longest
    event-loop stall (10 ms interval timer) and main-thread time in xterm parsing, xterm rendering
    and the session's middleware (`emitOutput` and everything it calls synchronously);
  - per-layer throughput of the same `y\r\n` output written into a bare xterm (not opened /
    opened), the tab's xterm, `tab.write()`, and `session.emitOutput()`;
  - open/close time of N local tabs, and how many closed tabs are still alive after forced full
    GCs (WeakRefs; a control object proves the GC ran).
- **Micro:** bun (JavaScriptCore, the web view's engine) for the middleware; cargo tests for the
  stream pump; `cargo test --release -p tabby-ssh --test sftp -- --ignored --nocapture
  sftp_throughput` for SFTP; `frontend/dist` chunk attribution from the source maps.
- Machine: 16 cores shared with three other sweeps (load 3-13), Xvfb, software GL. Absolute numbers
  are noisy; every before/after below is from runs made back to back on the same build profile.

## Results (A/B, same build profile, alternating runs)

`tabby-baseline` = this branch with the optimisation commits' sources reverted (probe and the
merged sweeps kept); `tabby-after` = this branch. Non-LTO release builds, WebGL renderer, two runs
each (ranges).

| metric | before | after |
|---|---|---|
| keystroke echo, median | 20 ms | 3-4 ms |
| `seq 1 1000000` | 4.9-5.9 MB/s | 6.4-7.1 MB/s |
| `yes` (16 MB) | 2.5-2.9 MB/s | 2.4-3.1 MB/s (xterm-bound, unchanged) |
| `base64 -w 0` (16 MB) | 17.4-20.7 MB/s | 27.9-34.6 MB/s |
| middleware time during `yes` / `base64` | 538-709 / 341-365 ms | 45-57 / 16-25 ms |
| closed tabs alive after GC (20 opened and closed) | 19 | 0 |
| main JS chunk | 2860 KB (gzip 813) | 2443 KB (gzip 679) |
| startup, web view origin → app mounted (7 runs each, median) | 376 ms | 352 ms |
| startup, process launch → shell prompt (median) | 1153 ms | 1110 ms |

LTO release build, before (first baseline run, higher load) vs after: echo 20 → 4 ms, seq 2.7 →
6.5 MB/s, yes 1.6 → 3.2 MB/s, base64 13.1 → 34.5 MB/s, launch → prompt 1899 → 1389 ms.

Where the time goes now (16 MB `yes`, 5.1 s): xterm.js parsing 3.8 s, xterm rendering 0.07 s,
Tabby's middleware 0.03 s. A bare, unopened xterm.js parses `y\r\n` at ~9 MB/s in this
WebKitGTK; the terminal's own xterm reaches ~4.5 MB/s with its renderer and addons. CPU over a
full probe run: Rust/UI process 8 s, web process 28 s.

## Findings

| id | where | what / why | conf. | decision |
|---|---|---|---|---|
| P1 | `crates/tabby-stream/src/output.rs` pump | Every batch was held for the full 16 ms flush interval, adding up to 16 ms to every echoed key (measured median echo 20 ms). The Electron app sent immediately. | high | **fixed** (a368c9fc): a batch waits only until one interval after the previous message, so output after a quiet period goes out at once and sustained output is still one message per interval. Echo 20 → 3-4 ms. Tests `output_after_a_quiet_period_is_sent_at_once` (fails before), `sustained_output_is_coalesced`. |
| P2 | same, `utf8.rs` | The batch buffer copied the first message and the UTF-8 splitter copied the whole batch again (`write(&[u8])`). | high | **fixed** (a368c9fc): first message moved in, `Utf8Splitter::write_owned` returns the batch itself when nothing is held back. Test `write_owned_matches_write`. Saves two 64 KB copies per batch; not separately visible in the probe. |
| P3 | `plugins/tabby-terminal/src/features/zmodem.ts` | `ZModem.Sentry.consume()` (on every terminal's output) copies each chunk into a JS number array and `to_terminal` copies it back: ~500 ms per 16 MB in JSC (bun), more than xterm's parse of long-line output. | high | **fixed** (e41f0cec): chunks without ZDLE (0x18), while no session, detection or partial header is pending, bypass the sentry. In-app middleware time 341-709 → 16-57 ms; base64 +60 %. Vitest `zmodem.test.ts` (pass-through without copy, detection, header split across chunks — fails if the cache check is removed, stray ZDLE). zmodem sz/rz still pass in the polish harness. |
| P4 | `plugins/tabby-terminal/src/middleware/loginScriptProcessing.ts` | SSH/telnet/serial sessions decoded every output chunk to a string for login scripts, also after all scripts ran. | high | **fixed** (6d424942): decoded only while a script waits. Node test `loginScriptProcessing.test.ts`. Saves one full TextDecoder pass per chunk (~10-20 ms per 16 MB). |
| P5 | `plugins/tabby-auto-sudo-password/src/promptMatcher.ts` | Decoded every SSH chunk to find the last line. | high | **fixed** (1909023b): finds the line break in the bytes, decodes only what follows; skips lines too long to be a prompt without decoding. 16 MB of lines 23 → 0.5 ms, long lines 27 → 8 ms (bun). Existing tests pass. |
| P6 | `plugins/tabby-terminal/src/api/baseTerminalTab.component.ts` | Closed terminal tabs (with their session, xterm and scrollback) stayed in memory for 30 s: the inactive-tab `debounce` timer kept the subscription alive. Found with a node heap snapshot of the jsdom test. Repeatedly opening/closing tabs held every tab closed in the last 30 s. | high | **fixed** (44796637): `takeUntil(destroyed$)`. In-app 19/20 → 0/20 alive; jsdom `frontend/src/tabLeak.test.tsx` fails before. |
| P7 | `plugins/tabby-better-sidebar/src/i18n/index.ts` | fr/es/de/zh tables (~165 KB) in the startup chunk for everyone. | high | **fixed** (ddd1a442): loaded when the language is active; `t()` is reactive so views update. |
| P8 | `plugins/tabby-terminal/src/frontends/xtermFrontend.ts` | `@xterm/addon-ligatures` (~185 KB, a font parser) in the startup chunk; the setting is off by default. | high | **fixed** (ddd1a442): imported when enabled (terminal probe with `ligatures: true`: addon loaded). |
| P9 | `plugins/tabby-settings/src/components/releaseNotesTab.component.ts` | `marked` (43 KB) eager for one tab. | high | **fixed** (ddd1a442): imported when release notes load. P7-P9 together: main chunk 2860 → 2443 KB, startup −24 ms to mount, −43 ms to prompt. |
| P10 | `frontend/src/entry.tsx` `loadPlatform` | `tabby-tauri` and its integrations chunk load one after the other. | med | not an issue: loading them in parallel measured 40 → 37 ms (noise); reverted. |
| P11 | `frontend/dist` | Icon sets (2.4 MB, 3 MB, 12.5 MB dashboard icons), locales, color schemes, probes, platforms are already separate lazy chunks; no duplicated modules found. The theme SCSS (~400 KB of Bootstrap as a JS string) is needed at boot. | high | not an issue |
| P12 | xterm.js parsing in WebKitGTK | Dominates throughput (74 % of `yes`, 57 % of base64 after the fixes); bare xterm.js parses `y\r\n` at ~9 MB/s here. Unicode11, image (sixel on by default) and search addons cost ~30 % over a bare terminal. | high | deferred: upstream/engine; turning off sixel by default would be a behaviour change. |
| P13 | Rust release profile (`opt-level = "s"`) | Rust is ~20 % of CPU in a full run (mostly WebKit's UI process); SFTP in Rust does ~640 MB/s up and down over loopback with 256 KB requests, far above what IPC delivers. | high | not worth it: no hot path in our crates; left as is. |
| P14 | SFTP transfers (`plugins/tabby-ssh/src/session/sftp.ts`, `crates/tabby-ssh/src/sftp.rs`) | Sequential 256 KB request per IPC round trip. Rust side measured at 630-640 MB/s; scp comparison could not run against the test sshd (scp exited with an error). | med | deferred: pipelining several requests would help over high-latency links only; needs an end-to-end measurement against a remote host. |
| P15 | `plugins/tabby-core/src/services/config.service.ts` | `save()` bumps the global epoch twice, re-running every config reader in the app. Saves are user actions (settings, sidebar edits), never per output or keystroke. | high | not an issue (cold) |
| P16 | `plugins/tabby-core/src/components/baseTab.component.ts` | One `Version` per tab for title, activity, focus, color...; setters bump even when the value is unchanged. Only that tab's header re-runs; activity is set once until cleared. | med | deferred (low value): an equality guard would save re-runs only for programs that set the same title repeatedly. |
| P17 | `plugins/tabby-terminal/src/session.ts` | Each chunk is decoded once to a string for `output$` and xterm (which re-encodes to UTF-32). Writing bytes to xterm would skip TextDecoder but changes the plugin-facing `output$`/`write(string)` API. | med | deferred (refactor lane, API): decode cost is ~1 % of the time measured. |
| P18 | `crates/tabby-stream/src/flow.rs` / `plugins/tabby-local/src/session.ts` | Output is acked when handed to the middleware, not when xterm has parsed it, so a flood can queue in xterm's write buffer beyond the 4 MB credit. Same as the Electron app; the UI stayed responsive (max stall 35-75 ms). | med | deferred: acking after xterm's write callback would tie PTY backpressure to rendering speed; needs care with SSH/telnet sessions sharing the path. |
| P19 | `frontend/src/entry.tsx` probes | Every boot imported five probe chunks and made five `env_vars` calls. | high | fixed by the refactor sweep (`probes.ts` reads the env once); the perf probe joined it. |

Counts: 19 findings; 9 fixed here (P1-P9), 1 fixed by another sweep (P19), 5 deferred, 4 not an
issue.

## Verification

- `bun run typecheck`, `bun run lint` (0 errors), `bun run test` (vitest 241, unit 227, ssh-term
  31, cargo all ok; `forward::jump_host_over_a_direct_tcpip_channel` failed once under load and
  passed in 2 further workspace runs and 11 targeted runs — unrelated to the stream change, which
  doesn't touch SSH channel streams' setup), `cargo clippy --workspace --all-targets -D warnings`,
  `bun run check:commands`, `bun run build`.
- Real app (release build): boot probe, terminal probe (WebGL + ligatures), connections probe
  (after the probe fix below), polish harness `ssh terminal sidebar` sections (zmodem, links,
  drop, context menu, forwards), `plugins/tabby-tauri/e2e/run.sh` (streams): all PASS.
- `frontend/src/connectionsProbe.ts`: the telnet greeting is sent on connect and now reaches the
  terminal without the 16 ms delay, before the probe subscribed to `output$`; the probe also reads
  the terminal buffer now (d486e76e). The terminal itself showed the greeting.
