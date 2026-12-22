# AGENTS.md

Project-specific guidance for AI coding agents.

Tabby Web serves the Tabby terminal as a web app and runs the config sync service the desktop app talks to. It lives
in `web/` of the Tabby monorepo: the root `AGENTS.md` covers the remotes, branches, commits and comments, and this
file covers `web/`. Paths here are relative to `web/` unless they start with `../`.

Tabby Web was its own repository until it was merged in with its history. Its upstream is `Eugeny/tabby-web`; the
fork replaces upstream's Django + Angular code with Rust (plan: `docs/MIGRATION_PLAN.md`), so most changes are
fork-only now. A fix that also applies to upstream's Python or TypeScript is offered there separately, by hand, from
a GitHub fork of it.

## Repository layout

`web/` is its own Cargo workspace (edition 2024), apart from the desktop's at the root: it builds the `tabby` binary
and the UI's WebAssembly bundle. The Django and Angular
code is gone; the last release that shipped it is the rollback target (`docs/DEPLOYMENT.md`).

| Path | What it is |
| --- | --- |
| `crates/core/` | Domain logic with no web dependencies: `config.rs` (environment), `entities/`, services (`users`, `configs`, `versions`, `gateways`, `sponsors`, `roles`, `shared_profiles`, `admin/`, `audit`), `oauth/` (providers, pipeline, duplicate-account rules) |
| `crates/migration/` | sea-orm migrations, `mNNNN_*.rs`, registered in `lib.rs`; raw per-dialect SQL in `src/sql/` |
| `crates/server/` | The `tabby` binary: axum router, REST API (`src/api/`, one module per resource), sessions, CSRF, auth, static pages, and the clap CLI (`src/cli/`) |
| `crates/server/tests/` | Integration tests against wiremock providers and gateways; `fixtures/` holds the Phase 0 contract and bug fixtures, `contract/` the Docker harness that captured them |
| `crates/app/` | Leptos UI (`tabby-app`): SSR with the `ssr` feature, the browser bundle with `hydrate`; server functions under `/_sf/`; UI text in `locales/` (README: Translations) |
| `scripts/seed_translations.py` | Seeds `crates/app/locales/` from the desktop app's JSON catalogs (`../locale/`) |
| `bridge/` | TypeScript bridge between the page and the Tabby app in the terminal iframe, built with Bun into `public/bridge/` (git-ignored) |
| `style/tabby.css` | The UI's stylesheet, bundled by cargo-leptos |
| `public/` | Static assets copied into the site root: fonts and icons; the bridge and the Tabby app build into it |
| `docs/` | `DEPLOYMENT.md` (deployment and upgrade guide), `RELEASE_NOTES.md`, `MIGRATION_PLAN.md` |
| `webapp/` | The Tabby app in the terminal iframe: the desktop's Solid UI (`../frontend/`, `../plugins/`) on the web platform in `webapp/src/platform/`, built with the desktop's Vite config into `public/tabby-app/` (git-ignored). `src/platform/ssh/` runs SSH in the page: the desktop's Rust client as WebAssembly behind tabby-ssh's russh shim, over gateway sockets |
| `deploy/helm/tabby-web/` | Helm chart for the image; `ci/*-values.yaml` are the variants CI lints and renders |
| `Dockerfile` | Bun bridge + webapp + SSH wasm → cargo-leptos site → cross-compiled `tabby` → Debian slim runtime, run as `tabby` on 8080 by `scripts/docker/`. Its context is the repository root (`docker build -f web/Dockerfile .`), filtered by `Dockerfile.dockerignore` |

## Commands

| Command | Purpose |
| --- | --- |
| `bun install --cwd bridge` then `bun run --cwd bridge build` (or `watch`) | Build the bridge into `public/bridge/`; needed before any cargo-leptos build |
| `cargo leptos watch` | Server, WASM and CSS with live reload on 127.0.0.1:3000 |
| `cargo leptos build --release` | Release site in `target/site/` plus the server binary |
| `cargo run -p tabby-server --bin tabby -- serve` | Run the server alone (migrates first) |
| `bun run --cwd webapp build` (or `dev`) | Build the Tabby app into `public/tabby-app/` (installs the root bun workspace first if needed); `bun run --cwd webapp typecheck`, `test` |
| `cargo run -p tabby-server --bin tabby -- --help` | `migrate`, `user`, `gateway` (`gateway serve` is the connection gateway, `crates/core/src/gateways/server.rs`), `role`, `profile`, `audit` |
| `cargo fmt --all` | Format (`rustfmt.toml`: 120 columns) |
| `cargo clippy --workspace --all-targets -- -D warnings` | Lint; also `-p tabby-app --no-default-features --features ssr`, and `--features hydrate --lib --target wasm32-unknown-unknown` |
| `cargo test --workspace` | Unit and integration tests on SQLite; `TABBY_TEST_ROLES_DATABASES` and `TABBY_TEST_ADMIN_DATABASES` (`<url>,<url>`, throwaway databases) add MariaDB/Postgres, and `TABBY_TEST_SERVER_DATABASE` (one URL) runs the server tests there, each in a new database it leaves behind |
| `bun run --cwd bridge typecheck`, `bun test --cwd bridge` | Bridge checks |
| `docker compose up -d` | Full stack with MariaDB on port 9090 (needs `SECRET_KEY` and `DB_PASSWORD` in `web/.env`) |

Local settings go in `web/.env` (`dotenvy`); `DATABASE_URL=sqlite:///tabby.sqlite3` and `DEBUG=1` are
enough for development.

## CI

`../.github/workflows/web-ci.yml` runs, when `web/` or the desktop sources it builds from change, `cargo fmt --check`, the three clippy runs, `cargo test` on SQLite and again against
MariaDB and Postgres service containers (after `tabby migrate` twice), the bridge typecheck/build/test, the webapp typecheck/test/build, `helm lint` and
`helm template` over the chart, and a release `cargo leptos build`. Run at least fmt, clippy and the tests locally.
The root `codeql-analysis.yml` scans the whole tree. `web-build.yml` makes the SBOM, the dependency report and the
vulnerability scan (with `../scripts/dependency-report.mjs`), builds the amd64 + arm64 image and the release
tarballs from the Dockerfile's `dist` stage, attests their provenance and SBOM, and drafts a release for a `web-v*`
tag (`v*` tags are the desktop app's).
Validate workflow edits with `actionlint`.

When a change can't be checked beyond lint and tests, say what was and wasn't run. Providers are tested against
mocks only: don't claim a login flow works unless it was exercised against a real or local provider.

## Toolchain

Rust stable (no `rust-toolchain.toml`; the image pins `RUST_VERSION`), cargo-leptos 0.3.13, Bun 1.x, wasm-opt from
binaryen. The webapp build also compiles the SSH client (`../crates/tabby-ssh-web`) to WebAssembly
(`webapp/scripts/ssh-wasm.mjs`): clang, and `wasm-bindgen-cli` at the version that crate pins. `Cargo.lock` holds the exact versions. Leptos breaks APIs between minor releases, so the `leptos*` crates,
`wasm-bindgen` and cargo-leptos move together. Bumping a toolchain or a major dependency is its own change on a
`deps/` branch, never a side effect of a feature.

## Configuration

Settings come from the environment, read once in `Settings::from_env` (`crates/core/src/config.rs`) and passed down;
nothing else calls `std::env::var`. A new variable goes there, then in the README's environment table, the commented
examples in `docker-compose.yml`, `docs/DEPLOYMENT.md` where it concerns deployment, and the Helm chart: a value in
`deploy/helm/tabby-web/values.yaml` and its entry in `templates/_helpers.tpl` (`plainEnv`, or `secretEnv` for a
secret) - in the same commit. Booleans go through `parse_bool`. A variable that stops doing anything goes into
`ignored` so startup warns about it, and its rows and chart value leave the docs in the same commit: a stale row is
worse than a missing one, because it reads as supported.

### Adding an auth provider

Login buttons are built from what is configured, so a provider has five places to touch:

1. A `Backend` variant in `crates/core/src/oauth/mod.rs`, added to `BACKENDS` (button order), `name()` (the URL
   segment and `provider` column, which never changes once shipped), `prefix()`, `button()`, and to
   `is_configured` if it needs more than `_KEY` and `_SECRET`.
2. Its variables in `SOCIAL_KEYS` (`crates/core/src/config.rs`).
3. Its endpoints, scope, PKCE and nonce in `start`, and its user mapping in `finish`
   (`crates/core/src/oauth/providers.rs`): the immutable subject id as `uid`, the email only with the provider's
   verified flag, `extra_data`, and groups if roles should see them.
4. Tests in `crates/server/tests/oauth.rs` against wiremock: new user, returning user, verified-email match, and an
   unverified email that must not match.
5. The README's provider table and callback URL (`/api/1/auth/social/complete/<backend name>/`), the
   `docker-compose.yml` comments, the OAuth section of `docs/DEPLOYMENT.md`, and the chart's `auth` values.

## Database

The Rust server owns the Django schema (`app_user`, `app_config`, `app_gateway`, `social_auth_usersocialauth`) and
adds its own `tabby_*` tables. Change the schema with a new `crates/migration/src/mNNNN_*.rs`, registered in
`lib.rs`. Never edit a migration that has already been committed. Migrations only add
while a Django release is still a supported rollback target (`docs/DEPLOYMENT.md`). MariaDB/MySQL is the default deployment,
SQLite the common dev setup, and Postgres fully supported: write SQL all three accept, or one file per dialect in
`src/sql/`, and run the tests against all three when a migration or query changes.

## Security

The backend issues sync tokens to the desktop app and signs connection-gateway credentials
(`CONNECTION_GATEWAY_AUTH_*`). Don't log tokens, secrets or config contents (`?auth_token=` is redacted from request
logs; keep it that way), and don't widen CORS origins, the trusted CSRF origins or the hosts a login's `next` may
point at without saying why in the commit body. A user may only ever read or write their own configs: check
ownership in every query an endpoint touches. Admin server functions take session auth only, never a sync token,
and every admin mutation writes its audit row in the same transaction.

## Nothing private is committed

No real secret, `.env`, `app-dist/` download, `*.sqlite3` database, or `public/bridge/` and `public/tabby-app/`
build output. Fixtures use the made-up users and tokens of `contract/seed.py`, never a real account's config,
token or email.

## Tests

`cargo test --workspace` from the root; add `--no-fail-fast` when hunting failures, or one failing test binary
hides the ones after it. A bug fix comes with the test that would have caught it. Not obvious from the suites:

- **The contract fixtures are the contract, not a snapshot.** `tests/fixtures/contract/` was recorded from Django
  and `tests/replay.rs` checks the router against the cases enabled in `tests/replay/enabled/*.txt`. When one
  fails, fix the Rust side. A behaviour changed on purpose stays disabled there and gets its own test against
  `fixtures/bugs/<id>.json` (`tests/replay/README.md`).
- **Bind test listeners to `127.0.0.1:0`.** On the maintainer's Windows PC fixed ports can fall in Windows'
  reserved range.
- **`e2e_serve` is `#[ignore]`d on purpose:** `bun run --cwd bridge test:e2e` starts it for Playwright.
- MariaDB and Postgres run only when `TABBY_TEST_*_DATABASES` or `TABBY_TEST_SERVER_DATABASE` is set; a SQLite-only pass says nothing about them.
  When only SQLite ran, say so.

## Branches

As in the root `AGENTS.md`. A branch that changes both `web/` and the desktop app is one branch.

## Versions

Version bumps go through `bumpversion` (`.bumpversion.cfg`, run in `web/`), which updates the workspace
`Cargo.toml`, `bridge/package.json` and the Helm chart's `Chart.yaml` together and tags the commit `web-v<version>`.
Don't edit those versions by hand.

## Comments

Terse. One line is the median here and three is already long - match that in every language, workflows and shell
included. Explain *why*: a provider's quirk, Django behaviour being matched, a constraint, a decision that reads as
a mistake without it. Point at the plan section rather than repeating it (`(plan §3.6)`). Never restate what the
line does, and leave code that holds no surprise uncommented. Prefer tightening an existing comment to adding one
beside it. The long explanation goes in the commit body.
