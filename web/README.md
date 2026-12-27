# Tabby Web

![](docs/screenshot.png)

This is the [Tabby terminal](https://github.com/SilentSpud/tabby), served as a web app. It also provides the config
sync service the Tabby desktop app talks to.

This fork replaces upstream's Django backend and Angular frontend with a single Rust server: an
[axum](https://github.com/tokio-rs/axum) API, with a [SolidJS](https://www.solidjs.com) UI built from the desktop
app's frontend and a small TypeScript bridge between the page and the Tabby app in the terminal iframe. Existing deployments upgrade in place:
same URLs, environment variables, database rows, OAuth callback URLs and sync tokens. See
[the release notes](docs/RELEASE_NOTES.md) for what changes and [the upgrade guide](docs/DEPLOYMENT.md#upgrading-from-the-django-version)
before switching an existing instance.

# How it works

Tabby Web serves the Tabby app as a web application while managing config files and logins, and provides TCP
connections through a [connection gateway](docs/DEPLOYMENT.md#connection-gateway), a separate process.

One binary, `tabby`, holds the REST API (`/api/1/`), the OAuth flow, the UI, the admin zone (`/admin`), the
command-line admin tools and the gateway. It migrates the database at startup.

The terminal fills the page. Managing configs, account settings, the admin zone and logging in or out are under
**Settings → Tabby Web** inside the terminal; while no terminal can load, a bar at the top of the page offers them.

# Documentation

- **[Deployment guide](docs/DEPLOYMENT.md)**: Compose, prebuilt images and tarballs and how to verify them, the
  [Helm chart](docs/DEPLOYMENT.md#kubernetes-helm), reverse proxies, OAuth setup, roles, upgrading, troubleshooting
- **[Release notes](docs/RELEASE_NOTES.md)**: behaviour changes from the Django version
- **[Migration plan](docs/MIGRATION_PLAN.md)**: the design of the Rust rewrite
- **[Connection gateway](docs/DEPLOYMENT.md#running-a-gateway)**: running one, for SSH and Telnet

# Quickstart (Docker Compose)

You'll need:

* OAuth credentials from at least one [provider](#authentication-providers).
* For SSH and Telnet: a [connection gateway](docs/DEPLOYMENT.md#running-a-gateway); `docker compose --profile gateway
  up -d` starts one too.

```bash
printf 'SECRET_KEY=%s\nDB_PASSWORD=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 16)" > .env
docker compose up -d                                       # build from source (in web/)
docker compose -f docker-compose.prebuilt.yml up -d        # or pull the published image
```

Both start Tabby Web on port 9090 with MariaDB. Running takes about 1 core and 256 MB; building the image takes
4 GB of RAM ([system requirements](docs/DEPLOYMENT.md#system-requirements)). The image carries the Tabby app it was built with (see
[Building the Tabby app](#building-the-tabby-app)); there are no versions to install.

Make yourself an administrator once you've logged in:

```bash
docker compose exec tabby tabby user set-staff <your username> true --superuser
```

For SSH and Telnet, enter your connection gateway address and auth token in Settings once logged in.

`GET /healthz` (the process is up) and `GET /readyz` (the database answers, else 503) are there for probes; the
image's `HEALTHCHECK` runs `tabby healthcheck`. Kubernetes and Compose examples are in the
[deployment guide](docs/DEPLOYMENT.md#health-checks).

## Environment variables

Read from the environment, or from `.env` in the working directory.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | required | `mysql://`/`mariadb://`, `postgres://`/`postgresql://`, or `sqlite:///relative.db` / `sqlite:////absolute.db` |
| `SECRET_KEY` | required unless `DEBUG` | Signs sessions and CSRF tokens. `DJANGO_SECRET_KEY` is still read |
| `PORT` | `80`; `8080` in the image | Listening port |
| `DEBUG` | off | `1`, `true`, `yes` or `on` (any case); anything else is off |
| `FRONTEND_URL`, `BACKEND_URL` | unset | Split deployments: where `/` redirects and logins land, and the hosts a login's `next` may point at. `BACKEND_URL` is also the OAuth callback's origin |
| `CORS_EXTRA_URL` | `FRONTEND_URL` | Origin allowed to call `/api/1/` with credentials |
| `SESSION_COOKIE_DOMAIN` | the CORS host | Session cookie domain in split deployments |
| `APP_ORIGIN`, `SITE_ORIGIN` | unset | Serve the Tabby app from its own origin, framed only by the site's; [deployment](docs/DEPLOYMENT.md#the-tabby-app-on-its-own-origin) |
| `HTTP_HEADER_TIMEOUT`, `HTTP_BODY_TIMEOUT` | `30` | Seconds to send a request's headers (also the idle keep-alive limit) and between body chunks; `0` is off |
| `HSTS_MAX_AGE` | `31536000` | `Strict-Transport-Security` age on HTTPS requests (`X-Forwarded-Proto: https`); `0` sends none |
| `HSTS_INCLUDE_SUBDOMAINS` | off | Adds `includeSubDomains` |
| `CSP_GATEWAY_SOURCES` | `ws: wss:` | Where the page may open gateway WebSockets ([CSP](docs/DEPLOYMENT.md#content-security-policy)) |
| `CSP_WEBSOCKET_SOURCES` | none | Where the app's WebSocket terminal profiles may connect, e.g. `wss://ttyd.example.com` ([CSP](docs/DEPLOYMENT.md#content-security-policy)) |
| `SOCIAL_AUTH_*` | unset | [Login providers](#authentication-providers) |
| `TRUSTED_PROXIES` | unset | Comma- or space-separated addresses and CIDR blocks of your reverse proxies. Their `FORWARD_AUTH_HEADER` is believed, the anonymous gateway limit and local login lockouts take the client from their `X-Forwarded-For`, and `X-Forwarded-Host` and `X-Forwarded-Proto` are read only from them (unset: from anyone) |
| `FORWARD_AUTH_HEADER` | unset | Forward-auth login: the header a trusted proxy names the signed-in user in, e.g. `Remote-User`; needs `TRUSTED_PROXIES` ([details](docs/DEPLOYMENT.md#forward-auth-login)) |
| `LOCAL_LOGIN` | off | Username and password login for accounts an administrator creates ([local login](docs/DEPLOYMENT.md#local-password-login)) |
| `SMTP_URL`, `SMTP_FROM` | unset | Mail relay for two-step login codes, e.g. `smtps://user:password@mail.example.com:465` and `Tabby <tabby@example.com>`; both or neither ([two-step login](docs/DEPLOYMENT.md#two-step-login)) |
| `CONNECTION_GATEWAY_AUTH_CA`, `_CERTIFICATE`, `_KEY` | unset | PEM files for gateway admin connections; must exist at startup |
| `CONNECTION_GATEWAY_TLS_INSECURE` | off | Skip gateway certificate and hostname checks (the Django behaviour) |
| `CONNECTION_GATEWAY_REQUIRE_LOGIN` | on | Only signed-in users can connect through the shared gateways; `0`/`false`/`off` lets anonymous visitors connect, limited per IP ([details](docs/DEPLOYMENT.md#gateway-access-and-limits)) |
| `TABBY_AUTH_TOKEN` | unset | Read by `tabby gateway serve` only: the token its clients present ([details](docs/DEPLOYMENT.md#running-a-gateway)) |
| `GITHUB_ELIGIBLE_SPONSORSHIPS`, `GITHUB_SPONSORS_MIN_PAYMENT` | unset | Seed the roles on first start only; see [roles](docs/DEPLOYMENT.md#roles-and-connection-limits) |
| `RUST_LOG` | `info,sqlx=warn` | Log filter |
| `SITE_ROOT` | `public`; set in the image | Where the UI's built files are |

`GA_ID`, `GA_DOMAIN`, `DOCKERIZE_ARGS`, `ALLOW_TABBY_SH_EMBED`, `APP_DIST_STORAGE`, `NPM_REGISTRY`, `FRONTEND_BUILD_DIR` and `LEPTOS_*` are no longer used; the server logs a warning if they're set.

### Authentication providers

Only providers with all their variables set appear as login buttons. Register each callback URL with the provider
exactly as shown, trailing slash included.

| Provider | Variables | Callback URL |
| --- | --- | --- |
| GitHub | `SOCIAL_AUTH_GITHUB_KEY`, `SOCIAL_AUTH_GITHUB_SECRET` | `/api/1/auth/social/complete/github/` |
| GitLab | `SOCIAL_AUTH_GITLAB_KEY`, `SOCIAL_AUTH_GITLAB_SECRET`, optional `SOCIAL_AUTH_GITLAB_API_URL` for self-hosted | `/api/1/auth/social/complete/gitlab/` |
| Google | `SOCIAL_AUTH_GOOGLE_OAUTH2_KEY`, `SOCIAL_AUTH_GOOGLE_OAUTH2_SECRET` | `/api/1/auth/social/complete/google-oauth2/` |
| Microsoft (any account) | `SOCIAL_AUTH_MICROSOFT_GRAPH_KEY`, `SOCIAL_AUTH_MICROSOFT_GRAPH_SECRET` | `/api/1/auth/social/complete/microsoft-graph/` |
| Azure AD (one tenant) | `SOCIAL_AUTH_AZUREAD_TENANT_OAUTH2_KEY`, `_SECRET`, `_TENANT_ID` | `/api/1/auth/social/complete/azuread-tenant-oauth2/` |
| Auth0 | `SOCIAL_AUTH_AUTH0_DOMAIN`, `SOCIAL_AUTH_AUTH0_KEY`, `SOCIAL_AUTH_AUTH0_SECRET`, optional `SOCIAL_AUTH_AUTH0_GROUPS_CLAIM` | `/api/1/auth/social/complete/auth0/` |
| Generic OIDC (Keycloak, Authentik, Forgejo/Codeberg…) | `SOCIAL_AUTH_OIDC_OIDC_ENDPOINT`, `SOCIAL_AUTH_OIDC_KEY`, `SOCIAL_AUTH_OIDC_SECRET`, optional `SOCIAL_AUTH_OIDC_NAME`, `SOCIAL_AUTH_OIDC_GROUPS_CLAIM` | `/api/1/auth/social/complete/oidc/` |

Prefix each callback with your public origin, e.g. `https://tabby.example.com/api/1/auth/social/complete/github/`.
Behind a reverse proxy the server builds that origin from `BACKEND_URL` if set, else from `X-Forwarded-Proto` and
`X-Forwarded-Host` (or `Host`), so the proxy must pass them; the CSRF check reads the same headers. With
`TRUSTED_PROXIES` set, only those peers' forwarded headers count. Provider-specific setup is in the
[deployment guide](docs/DEPLOYMENT.md#oauth-provider-setup).

Generic OIDC works with any OpenID Connect provider (Keycloak, Authentik, Authelia, Dex, Okta…).
`SOCIAL_AUTH_OIDC_OIDC_ENDPOINT` is the issuer URL, the part before `/.well-known/openid-configuration`, and
`SOCIAL_AUTH_OIDC_NAME` sets the button text (default `SSO`). Multi-factor authentication is up to the provider.
Behind Authelia, Authentik or oauth2-proxy you can also skip the login button: with `TRUSTED_PROXIES` and
`FORWARD_AUTH_HEADER` set, the user the proxy names is signed in ([forward-auth](docs/DEPLOYMENT.md#forward-auth-login)).
Forgejo works as generic OIDC with the instance's root URL as the endpoint, and Codeberg, which runs it, should too ([recipe](docs/DEPLOYMENT.md#forgejo-and-codeberg)).

# Administration

Staff users get an admin zone at `/admin` (users, roles, shared profiles, duplicate accounts, gateways, audit log). The
same actions are available from the command line:

```
tabby serve [--no-migrate]          run the server
tabby migrate                       bring the schema up to date
tabby healthcheck                   exit 0 if /readyz on PORT answers 200, else 1
tabby user list | show | enable | disable | set-staff | set-pro | set-gateway | regenerate-token
           | unlink | delete-config | delete | duplicates [--dry-run] | merge | email-index
tabby gateway list | add | edit | enable | disable | rm | probe
tabby gateway serve                 run a connection gateway
tabby role list | add | edit | rm | rule add|rm | grant | revoke | explain
tabby profile list | add | edit | rm | share | unshare
tabby audit [--since 7d]
```

`tabby <command> --help` lists the options. In Docker: `docker compose exec tabby tabby <command>`.

# Development setup

Requirements: Rust (stable, edition 2024) and [Bun](https://bun.sh), and for the app's SSH client the tools under
[Building the Tabby app](#building-the-tabby-app).

Tabby Web lives in `web/` of the [Tabby repository](https://github.com/SilentSpud/tabby), beside the desktop app whose
UI it serves. Put `DATABASE_URL=sqlite:///tabby.sqlite3` and `DEBUG=1` (or a `SECRET_KEY`) in `web/.env`, then, in `web/`:

```shell
bun run --cwd webapp build          # the app and the site's pages, into public/tabby-app/ and public/pages/
bun install --cwd bridge
bun run --cwd bridge build          # or `watch`, in its own terminal
cargo run -p tabby-server --bin tabby -- serve
```

`bun run --cwd webapp dev` rebuilds the app on change and `dev:pages` the pages (login, main view, dialogs, admin
zone: `webapp/src/page/`); reload the browser to see it. The pages alone (`build:pages`) need no Rust.

## Building the Tabby app

The terminal at `/terminal` is the Tabby desktop app's Solid UI with a web platform (`webapp/src/platform/`) in place
of Tauri: config comes from the server through the page's bridge, and connections go through the connection gateway.
`webapp/` builds it from the repository's `frontend/` and `plugins/` with the desktop's own Vite config into
`public/tabby-app/` (served at `/tabby-app/`), and writes `public/tabby-app/version.json`, the version
`/api/1/versions` reports. The app a server ships is the one at its own commit; `webapp/scripts/setup.mjs` installs
the root bun workspace first when it is missing.

SSH runs in the browser: the build compiles the desktop app's Rust SSH client (`crates/tabby-ssh-web` at the
repository root) to WebAssembly with `webapp/scripts/ssh-wasm.mjs`, which `build` and `dev` run first. It needs the
`wasm32-unknown-unknown` Rust target, clang (ring's C code is compiled for wasm32), `wasm-bindgen-cli` at the version
that crate pins (`cargo install wasm-bindgen-cli --version <x> --locked`; the script says which) and, optionally,
`wasm-opt` from binaryen. `TABBY_SSH_WASM=<dir>` uses a prebuilt one instead. `typecheck` and `test` don't need it.

Checks, as CI runs them:

```shell
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
bun run --cwd bridge typecheck && bun test --cwd bridge
bun run --cwd webapp typecheck && bun run --cwd webapp test
```

# Translations

The pages' text lives in `webapp/src/page/locales/`, one JSON file per locale. `en.json` is the English source; the
other files use the desktop app's codes (`de-DE.json`, `pt-BR.json`, ...) and hold only the keys they translate. A
missing key falls back to English. The terminal's text is the desktop app's
([`docs/TRANSLATING.md`](../docs/TRANSLATING.md)).

* **Edit or add a translation**: copy the key from `en.json` into the locale's file, under the same nesting, and keep
  every `%{placeholder}`. Add the file if the locale has none yet.
* **Add a UI string**: put it in `en.json`, grouped by area, and render it with `tr('area.key')` (or
  `tr('area.key', { name: value })`). `typecheck` fails when a used key is missing from `en.json`, and `test` when a
  translation has a key or placeholders English doesn't.
* **Add a language**: add its code and native name to `webapp/src/page/languages.json`, and its code to `LANGUAGES` in
  `crates/server/src/ui/locale.rs`.
* **Seed from the desktop app**: `python3 scripts/seed_translations.py` copies a translation from the app's JSON
  catalogs (`locale/*.json` at the repository root) wherever the English text is exactly one of their keys. Keys
  already in a locale file are kept, so it is safe to re-run.

The server picks the locale from the `tabby-lang` cookie (set by the language menu in Settings), else the browser's
`Accept-Language`, else `en-US`, and writes it into `<html lang>`, which the page takes its translations by.

# Security

* SSH connections are end to end: the SSH client runs in your browser, so keys, passwords and the session's
  plaintext never reach Tabby Web or the gateway, which only relays the encrypted stream. Host keys are verified
  against the known hosts in your config. Agent authentication, agent and X11 forwarding, port forwarding and proxy
  commands need the desktop app.
* SSH and Telnet traffic passes through a connection gateway. It's encrypted in transit, and Tabby Web verifies the
  gateway's certificate and hostname before handing it a token. A compromised gateway can still read Telnet
  traffic, and see which hosts you connect to.
* You can reduce that risk by [hosting your own gateway](docs/DEPLOYMENT.md#running-a-gateway), or
  your own copy of Tabby Web altogether.
