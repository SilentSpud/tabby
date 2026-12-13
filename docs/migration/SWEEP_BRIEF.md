You are a **sweep** workstream on the finished Tabby → Tauri v2 + SolidJS 2.0 migration. Read `docs/migration/WORKER_RULES.md` and follow it: branch `migration/ws-sweep-<name>` (name below); `git fetch origin` and base it on `origin/migration/tauri-solid` (your worktree may start elsewhere). The repo uses **bun** (`bun install` at the root, `bun run <script>`; never add yarn/npm lockfiles). Read `docs/migration/STATUS.md` (final summary), `CONTRACTS.md`, `TESTING.md`, and skim `docs/migration/notes/`.

Layout: Rust in `src-tauri/` (app shell) and `crates/tabby-{stream,pty,ssh,net,serial,system,plugins,dragout}`; frontend in `frontend/` (Vite) and `plugins/tabby-*/src` (Solid 2 packages on a custom DI in `plugins/tabby-core/src/di`); TS russh shim in `plugins/tabby-tauri/src/russh`; tests via `bun run test`; real-app probes via `frontend/scripts/realAppProbes.sh` (see `docs/migration/notes/final.md`, ~25 min; run the relevant individual probes instead when they cover your change).

## How to work
1. **Find**: sweep the whole codebase (Rust and TS) for your category. Use tools, not just reading (see your category). Record every finding in `docs/migration/sweeps/<name>.md`: id, file:line, what, why it matters, confidence, and decision (fixed / deferred with reason / not an issue).
2. **Fix** what is clearly worth it and safe: one logical change per commit, each with tests or a measurement that shows it. Don't change user-visible behaviour unless that is the fix (and say so). Don't touch generated files, lockfiles (except when removing a dependency, via `bun remove` / cargo), or `docs/migration/notes/*` history.
3. **Verify**: `bun run typecheck`, `bun run lint` (0 errors), `bun run test`, `cargo clippy --workspace --all-targets -- -D warnings`, `bun run check:commands`, `bun run build`, and the real-app probes that cover what you touched — all green before you finish.

## Coordination
Four sweeps run in parallel: **security**, **perf**, **deadcode**, **refactor**. Stay in your lane:
- deadcode deletes unused code/files/deps/exports; it does not restructure live code.
- refactor restructures live code (duplication, oversized modules, unclear boundaries, consistency); it does not delete unused code (leave that to deadcode; if you notice some, note it in your report) and must keep public plugin-facing exports stable (tabby-* package exports, CONTRACTS).
- perf changes hot paths; security changes trust boundaries/validation. Both keep edits surgical.
If your fix would overlap another sweep's lane, record it as deferred with the other sweep's name. Push early and often; merge `origin/migration/tauri-solid` again before finishing.

Done: committed and pushed; the report lists all findings with decisions; final reply under 300 words with counts (found / fixed / deferred) and the top items.
