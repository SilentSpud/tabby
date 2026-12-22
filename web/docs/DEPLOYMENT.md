# Tabby Web Deployment Guide

This guide covers deploying Tabby Web in production, and upgrading an instance that runs the old Django version.

## Table of Contents

- [Quick Start](#quick-start)
- [Prerequisites](#prerequisites)
- [Docker Compose Deployment](#docker-compose-deployment)
- [Prebuilt Images and Tarballs](#prebuilt-images-and-tarballs)
- [Kubernetes (Helm)](#kubernetes-helm)
- [Health Checks](#health-checks)
- [Reverse Proxy Configuration](#reverse-proxy-configuration)
- [Security Headers and Timeouts](#security-headers-and-timeouts)
- [The Tabby App on Its Own Origin](#the-tabby-app-on-its-own-origin)
- [OAuth Provider Setup](#oauth-provider-setup)
- [Forward-Auth Login](#forward-auth-login)
- [Administrators](#administrators)
- [Local Password Login](#local-password-login)
- [Two-Step Login](#two-step-login)
- [Roles and Connection Limits](#roles-and-connection-limits)
- [The Tabby App](#the-tabby-app)
- [Connection Gateway](#connection-gateway)
- [Upgrading to the Non-Root Image](#upgrading-to-the-non-root-image)
- [Upgrading from the Django Version](#upgrading-from-the-django-version)
- [Troubleshooting](#troubleshooting)

## Quick Start

```bash
git clone https://git.silentspud.com/silentspud/tabby.git
cd tabby/web

cat > .env <<EOF
SECRET_KEY=$(openssl rand -hex 32)
DB_PASSWORD=$(openssl rand -hex 16)
SOCIAL_AUTH_GITHUB_KEY=your_github_client_id
SOCIAL_AUTH_GITHUB_SECRET=your_github_client_secret
EOF

docker compose up -d --build
curl http://localhost:9090/api/1/auth/providers   # lists GitHub

# Access at http://localhost:9090
```

Compose reads `.env` for `${...}` substitutions. Variables the container needs must also be listed under
`environment:` in `docker-compose.yml` (as `- SOCIAL_AUTH_GITHUB_KEY=${SOCIAL_AUTH_GITHUB_KEY}`), or passed with
`env_file: .env`.

## Prerequisites

### System Requirements

| Resource | Run | Build the image |
|----------|-----|-----------------|
| CPU | 1 core | 2+ cores |
| RAM | 256 MB | 4 GB (Rust release build with LTO) |
| Disk | 500 MB + Tabby versions (~100 MB each) | 10 GB of build cache |

Building is the expensive part. On a small host, use the published image (`docker-compose.prebuilt.yml`) or build
elsewhere and push to a registry.

### Software Requirements

- Docker 23+ with Compose v2 (BuildKit is the default)

### OAuth Credentials

You need OAuth credentials from at least one provider; see [OAuth Provider Setup](#oauth-provider-setup).

## Docker Compose Deployment

### 1. Create the environment file

```env
SECRET_KEY=<openssl rand -hex 32>
DB_PASSWORD=<a strong password>
SOCIAL_AUTH_GITHUB_KEY=your_client_id
SOCIAL_AUTH_GITHUB_SECRET=your_client_secret
```

`SECRET_KEY` signs sessions and CSRF tokens. The server refuses to start without one unless `DEBUG` is on. If you
are upgrading, `DJANGO_SECRET_KEY` is still read, but logins don't carry over either way (see
[Upgrading](#upgrading-from-the-django-version)).

### 2. Configure docker-compose.yml

```yaml
services:
  tabby:
    build: .                     # or image: ghcr.io/silentspud/tabby/web:latest
    restart: always
    depends_on:
      - db
    ports:
      - "127.0.0.1:9090:8080"    # only the reverse proxy reaches it
    environment:
      - DATABASE_URL=mysql://root:${DB_PASSWORD}@db/tabby
      - SECRET_KEY=${SECRET_KEY}
      - SOCIAL_AUTH_GITHUB_KEY=${SOCIAL_AUTH_GITHUB_KEY}
      - SOCIAL_AUTH_GITHUB_SECRET=${SOCIAL_AUTH_GITHUB_SECRET}

  db:
    image: mariadb:10.7.1
    restart: always
    environment:
      MARIADB_DATABASE: tabby
      MYSQL_ROOT_PASSWORD: ${DB_PASSWORD}
    volumes:
      - db-data:/var/lib/mysql

volumes:
  db-data:
```

The server
waits up to 60 s for the database, so no wait script is needed, and it applies pending migrations at startup
(`tabby serve --no-migrate` skips that; run `tabby migrate` yourself then).

Postgres (`postgres://user:pass@host/db`) and SQLite (`sqlite:////data/tabby.sqlite3` on a volume) work as well as
MariaDB/MySQL.

The container listens on port 8080 and runs the server as the unprivileged `tabby` user (uid and gid 1000). It
starts as root only to hand that user a SQLite database left by an older, root-run image (see
[Upgrading to the non-root image](#upgrading-to-the-non-root-image)), then drops to it; `docker compose exec tabby
tabby ...` runs as `tabby` too. `/data` is owned by `tabby` and meant for a SQLite volume:

```yaml
    environment:
      - DATABASE_URL=sqlite:////data/tabby.sqlite3
    volumes:
      - tabby-data:/data
```

To never run anything as root, start the container with `user: "1000:1000"` (or `--user 1000:1000`, or a
Kubernetes `runAsUser`); the volume must then already belong to that user.

### 3. Start and verify

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f tabby
curl http://localhost:9090/readyz
```

`docker compose ps` shows the container as `healthy` once [its health check](#health-checks) passes. The log shows the migrations, the roles seeded on first start, any ignored variables, and
`listening on http://0.0.0.0:8080`.

## Prebuilt Images and Tarballs

The Build workflow publishes `ghcr.io/silentspud/tabby/web` for amd64 and arm64: `latest` from `main`, a dated
tag every night, and `1.2.3`, `1.2` and `1` for each `web-v1.2.3` release. Each release also has:

- `tabby-web-<version>-linux-x64.tar.gz` and `-linux-arm64.tar.gz`: the server binary and its site, to run
  without Docker
- `tabby-web.spdx.json` and `tabby-web.cdx.json`: the SBOM (SPDX and CycloneDX) of everything the image is built
  from: the server's crates, the bridge's and the Tabby app's npm packages, and the SSH client's crates
- `dependencies.md` and `dependencies.json`: every third-party package with its license, and the known
  vulnerabilities in them; `vulnerabilities.json` is the scanner's full output
- `SHA256SUMS`

The workflow run's summary shows the same report for every build, and the run keeps the SBOM and report as
artifacts.

### Verifying

Every image and tarball has two attestations, signed through Sigstore with the workflow's identity: SLSA build
provenance (the repository, commit, workflow and runner that built it) and the SBOM. Check them with the GitHub CLI:

```bash
gh attestation verify oci://ghcr.io/silentspud/tabby/web:latest --repo SilentSpud/tabby
gh attestation verify tabby-web-1.2.3-linux-x64.tar.gz --repo SilentSpud/tabby

# The SBOM attestation, and the SBOM itself
gh attestation verify tabby-web-1.2.3-linux-x64.tar.gz --repo SilentSpud/tabby \
    --predicate-type https://spdx.dev/Document/v2.3 --format json | jq '.[0].verificationResult.statement.predicate'
```

The image also carries BuildKit's own provenance and SBOM, which include every build stage:

```bash
docker buildx imagetools inspect ghcr.io/silentspud/tabby/web:latest --format '{{ json .Provenance }}'
docker buildx imagetools inspect ghcr.io/silentspud/tabby/web:latest --format '{{ json .SBOM }}'
```

### Without Docker

The binary is built on Debian 13 and needs glibc 2.41 or later (Debian 13, Ubuntu 25.04 or later). Set the
variables the image sets, then the ones from [the environment variables](../README.md#environment-variables):

```bash
tar -xzf tabby-web-1.2.3-linux-x64.tar.gz && cd tabby-web-1.2.3-linux-x64
export LEPTOS_OUTPUT_NAME=tabby-web LEPTOS_SITE_ROOT="$PWD/site" LEPTOS_SITE_PKG_DIR=pkg LEPTOS_ENV=PROD \
    LEPTOS_SITE_ADDR=0.0.0.0:8080 PORT=8080
export SECRET_KEY=... DATABASE_URL=sqlite:////var/lib/tabby-web/tabby.sqlite3
./tabby serve
```

Run it as an unprivileged user, under a service manager such as systemd. SIGTERM and SIGINT both stop it
gracefully: it stops accepting connections and gives open requests 10 seconds to finish.

## Kubernetes (Helm)

`deploy/helm/tabby-web/` is a Helm chart for the [prebuilt image](#prebuilt-images-and-tarballs): a Deployment
with the [probes](#kubernetes), a Service, an optional Ingress, and a Secret. It bundles **no database**: point
`database.url` at an existing MariaDB, MySQL or Postgres server, or enable `persistence` for SQLite on a volume
(one replica only).

```bash
git clone https://github.com/SilentSpud/tabby && cd tabby/web
helm install tabby deploy/helm/tabby-web -n tabby --create-namespace \
    --set database.url='mysql://tabby:...@mariadb.db:3306/tabby' \
    --set auth.github.key=... --set auth.github.secret=... \
    --set ingress.enabled=true --set 'ingress.hosts[0].host=tabby.example.com' \
    --set 'ingress.hosts[0].paths[0].path=/' --set 'ingress.hosts[0].paths[0].pathType=Prefix'
```

Every [environment variable](../README.md#environment-variables) has a value in `values.yaml`; an empty one keeps
the server's default.

- **Secrets.** `SECRET_KEY` comes from `secretKey`, or is generated on install and kept across upgrades. The
  database URL and the OAuth secrets go into the chart's Secret. To keep them out of values files, create a Secret
  whose keys are variable names (`DATABASE_URL`, `SECRET_KEY`, `SOCIAL_AUTH_GITHUB_SECRET`...) and set
  `existingSecret`: its keys override the chart's.
- **Security.** The pod runs as `tabby` (uid and gid 1000) with a read-only root filesystem, no capabilities and
  the runtime's default seccomp profile, so the entrypoint's root-only fix-ups don't run: a SQLite volume is made
  writable through `fsGroup`, and the gateway files (`gateway.authSecret`) are mounted group-readable.
- **Shutdown.** The server drains open requests on SIGTERM for up to 10 seconds. A 5-second `preStop` sleep comes
  first, so Services and ingresses stop sending it traffic before it stops accepting.
- **Ingress.** Keep the gateway relay's WebSockets open while idle, e.g.
  `nginx.ingress.kubernetes.io/proxy-read-timeout: "3600"` with ingress-nginx. Several replicas need sticky
  sessions for the [gateway limits](#gateway-access-and-limits).
- **First administrator.** After your first login:
  `kubectl -n tabby exec deploy/tabby-tabby-web -- tabby user set-staff <username> true --superuser`.

## Health Checks

Two unauthenticated endpoints for probes. They skip the session, CSRF and the request log, and answer on the
[app origin](#the-tabby-app-on-its-own-origin) too:

| Endpoint | Answers |
| --- | --- |
| `GET /healthz` | `200 ok` while the process serves requests; never touches the database |
| `GET /readyz` | `200 ok` when `SELECT 1` succeeds on the database within 3 s, otherwise `503 unavailable` |

The 503 body never carries the database error; the server logs it as a warning instead. Both responses are
`Cache-Control: no-store`.

A [gateway](#running-a-gateway) has neither endpoint: check that its port accepts connections, and turn the image's
`HEALTHCHECK` off for it.

`tabby healthcheck` requests `/readyz` on `127.0.0.1:$PORT` and exits 0 on a 200, 1 otherwise. It reads only
`PORT`: the rest of the configuration is the server's to check. The image needs no curl.

### Docker and Compose

The image declares `HEALTHCHECK CMD ["tabby", "healthcheck"]` (every 30 s, 10 s timeout, 3 retries, 60 s start
period for migrations), so `docker ps` and `docker compose ps` show `healthy` without any configuration. To change
the timing, or to let another service wait for Tabby Web:

```yaml
services:
  tabby:
    healthcheck:
      test: ["CMD", "tabby", "healthcheck"]
      interval: 10s
      start_period: 120s
  proxy:
    depends_on:
      tabby:
        condition: service_healthy
```

### Kubernetes

Liveness on `/healthz`, so a database outage doesn't restart every pod; readiness on `/readyz`, so pods leave the
Service while the database is unreachable; a startup probe for the migrations at startup:

```yaml
containers:
  - name: tabby-web
    image: ghcr.io/silentspud/tabby/web:latest
    ports:
      - containerPort: 8080
    startupProbe:
      httpGet: { path: /healthz, port: 8080 }
      periodSeconds: 5
      failureThreshold: 60
    livenessProbe:
      httpGet: { path: /healthz, port: 8080 }
      periodSeconds: 10
    readinessProbe:
      httpGet: { path: /readyz, port: 8080 }
      periodSeconds: 10
      timeoutSeconds: 5
```

Behind a reverse proxy the endpoints are public as well. They reveal only whether the database answers; block
them at the proxy if even that should stay internal.

## Reverse Proxy Configuration

The server takes the browser's host from `X-Forwarded-Host` (falling back to `Host`) and its scheme from
`X-Forwarded-Proto`, as Django did with `USE_X_FORWARDED_HOST` and `SECURE_PROXY_SSL_HEADER`. Both the OAuth callback
URL and the CSRF check on session writes (the request's `Origin` must name that host) use them, so the proxy must
send them; a proxy that rewrites `Host` without `X-Forwarded-Host` gets 403 on every write from the UI. Cookies get
the `Secure` flag when `X-Forwarded-Proto` is `https`, or when a split deployment's `FRONTEND_URL` is `https`.
`BACKEND_URL`, when set, overrides the forwarded headers for the OAuth callback.

Without `TRUSTED_PROXIES` these headers are read from anyone, so only the proxy should be able to reach the server.
With it set, they are read only on a connection whose peer is in the list; anyone else's are dropped, and the
request is taken at its `Host` over plain HTTP. List every proxy that talks to the server, or writes from the UI fail
the CSRF check and the OAuth callback URL loses its public host and `https`.

These headers are only trustworthy when the proxy overwrites them (as the configs below do), and when nothing but
the proxy can reach the server: publish its port on `127.0.0.1` or an internal network. A client talking to the
server directly can claim any host. Browsers can't set these headers on a cross-site request, so this doesn't open
the CSRF check to other sites, but it does let a direct client choose its OAuth callback host.

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name tabby.example.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://127.0.0.1:9090;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        # Relayed SSH and Telnet connections can sit idle for a long time
        proxy_read_timeout 1h;
    }
}
```

### Traefik

```yaml
http:
  routers:
    tabby:
      rule: Host(`tabby.example.com`)
      entryPoints:
        - websecure
      service: tabby
      tls:
        certResolver: letsencrypt

  services:
    tabby:
      loadBalancer:
        servers:
          - url: http://tabby:8080
```

Traefik sends the forwarded headers by default.

### Caddy

```caddyfile
tabby.example.com {
    reverse_proxy localhost:9090
}
```

Caddy sends the forwarded headers by default.

### Split deployments

Running the UI and the API on different hosts is still supported for API clients: set `FRONTEND_URL` (where `/`
redirects and where logins land), `BACKEND_URL`, and if needed `CORS_EXTRA_URL` and `SESSION_COOKIE_DOMAIN`. The UI
itself is always served by the `tabby` binary now. A login's `next` may only point at this host, `FRONTEND_URL` or
`BACKEND_URL`; anything else falls back to the default.

`https://tabby.sh` can't frame the instance or call its API; `ALLOW_TABBY_SH_EMBED` is ignored with a warning.

## Security Headers and Timeouts

### Content Security Policy

Every response carries a `Content-Security-Policy`. The pages (`/`, `/login`, `/admin`) get a fresh nonce each
time; the scripts Leptos inlines carry it, everything else loads from the site itself:

```
default-src 'self'; script-src 'self' 'nonce-<random>' 'wasm-unsafe-eval'; style-src 'self';
style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' ws: wss:;
frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
```

The page opens a WebSocket for each connection: to this server's relay for the shared gateways (`'self'`), or
straight to a user's own gateway from Settings, which can be anywhere, so `connect-src` allows any `ws:`/`wss:`
URL by default. If users only use their own gateways at known addresses, list those instead:
`CSP_GATEWAY_SOURCES="wss://gw1.example.com wss://gw2.example.com"`. With
[`APP_ORIGIN`](#the-tabby-app-on-its-own-origin), `frame-src` is that origin instead of `'self'`.

The Tabby app in the terminal iframe (`/terminal`, `/tabby-app/`) has its own policy:

```
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:;
connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'
```

`'wasm-unsafe-eval'` is for the terminal's image (sixel) decoder, `'unsafe-inline'` styles for the app's themes
and the user's custom CSS, `data:`/`blob:` for icons, fonts, image previews and downloads. Configs and gateway
connections go through the page; the one thing the app connects to itself is the server of a WebSocket terminal
profile. The app holds the user's decrypted secrets, so it may reach nothing else by default, and WebSocket
profiles fail with a CSP error in the browser console until you list their servers in `CSP_WEBSOCKET_SOURCES`
(`"wss://ttyd.example.com wss://k8s.example.com:6443"`). Keep that list short: anything on it is somewhere script
injected into the app could send those secrets. Served over HTTPS, the browser also refuses `ws://` (mixed
content): such profiles need `wss://`. A change to the app that needs more
(a worker, WebAssembly from elsewhere) goes in `terminal_csp` in `crates/server/src/security.rs`, which lists each
source with its reason. With `APP_ORIGIN`, `frame-ancestors` is `SITE_ORIGIN`.

Other responses (the API, redirects, error pages) get `default-src 'none'; frame-ancestors 'none'; base-uri 'none';
form-action 'none'`. `X-Frame-Options` stays as before: `DENY`, and `SAMEORIGIN` for the terminal.

### HSTS

Requests that came over HTTPS (`X-Forwarded-Proto: https`, the same signal as the cookies' `Secure` flag) get
`Strict-Transport-Security: max-age=31536000`. Browsers then refuse plain HTTP to that host for a year, so serve it
over HTTPS for good before you expose it. `HSTS_MAX_AGE` sets the age in seconds (`0` sends no header),
`HSTS_INCLUDE_SUBDOMAINS=1` adds `includeSubDomains`. Plain-HTTP requests never get the header.

### Timeouts

Against clients that hold connections open by sending slowly (slowloris):

| Variable | Default | |
| --- | --- | --- |
| `HTTP_HEADER_TIMEOUT` | 30 | Seconds a client has to send a request's headers. The clock also runs while a kept-alive connection waits for its next request, so it is the idle keep-alive timeout as well |
| `HTTP_BODY_TIMEOUT` | 30 | Longest pause, in seconds, between two pieces of a request body |

`0` turns one off. Neither limits how long a response takes or streams, nor how long a connection through the
[gateway relay](#gateway-access-and-limits) stays open: an upgraded WebSocket is past both. A reverse proxy that
keeps idle upstream connections should drop them before the server does (nginx `keepalive_timeout` in the
`upstream` block below 30 s), or it may now and then reuse one the server just closed.

## The Tabby App on Its Own Origin

By default the terminal iframe (`/terminal`) and the Tabby app (`/tabby-app/`) are served from the site's own
origin. Script that gets into the Tabby app, through a malicious config or plugin or a bug in the terminal, then
runs with the site's session: it could call the API and the admin zone as the user.

Set `APP_ORIGIN` to serve the app from a second hostname instead:

```env
APP_ORIGIN=https://tabby-terminal.example.net
SITE_ORIGIN=https://tabby.example.com
```

- The site's pages frame `APP_ORIGIN/terminal`, and that origin may only be framed by `SITE_ORIGIN`.
- The app gets its config and its connections from the page through a `MessagePort`: load and save the config
  the page chose, and open sockets through the gateways (through the page, so the gateway relay ticket never reaches the
  app). That is all it can ask for.
- Requests for `APP_ORIGIN` (by `Host` or `X-Forwarded-Host`) get only `/terminal` and `/tabby-app/`; `/` redirects
  to `SITE_ORIGIN`, anything else is 404. No session, no API, no server functions, no cookies.
- The site stops serving `/terminal` and `/tabby-app/` itself.

Requirements:

- A hostname the site's cookies don't reach. A different registrable domain (`example.net` beside
  `example.com`) is best: it is also cross-site to the browser. A sibling subdomain works too, but not one inside
  `SESSION_COOKIE_DOMAIN`, and the server refuses to start if it is. Two ports on one hostname don't separate
  cookies at all; use that for testing only.
- The proxy sends both hostnames to the same `tabby` server with the `Host` header (or `X-Forwarded-Host`) intact.
- Both on HTTPS in production, with the same `X-Forwarded-Proto` handling as the site.

Nginx, beside the site's `server` block from [Reverse Proxy Configuration](#reverse-proxy-configuration):

```nginx
server {
    listen 443 ssl http2;
    server_name tabby-terminal.example.net;

    ssl_certificate /path/to/terminal-cert.pem;
    ssl_certificate_key /path/to/terminal-key.pem;

    location / {
        proxy_pass http://127.0.0.1:9090;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Caddy:

```caddyfile
tabby.example.com, tabby-terminal.example.net {
    reverse_proxy localhost:9090
}
```

Traefik: add ``Host(`tabby-terminal.example.net`)`` to the router's rule
(``Host(`tabby.example.com`) || Host(`tabby-terminal.example.net`)``).

Check it: `curl -sI https://tabby-terminal.example.net/terminal` shows
`frame-ancestors https://tabby.example.com`, `curl -s -o /dev/null -w '%{http_code}'
https://tabby-terminal.example.net/api/1/user` prints `404`, and the terminal works at `https://tabby.example.com`.
Unset both variables to go back to one origin.

### Serial ports and the clipboard

The page frames the app with `allow="serial; clipboard-read"`, so serial profiles (the browser's Web Serial API:
Chrome, Edge and Opera, over HTTPS or on `localhost`) and Ctrl+Shift+V work from `APP_ORIGIN` as they do on one
origin. The server sends no `Permissions-Policy`. If the proxy adds one, it has to allow both features for the app:
`serial=(self "https://tabby-terminal.example.net"), clipboard-read=(self "https://tabby-terminal.example.net")` on
the site, and `serial=(self), clipboard-read=(self)` on `APP_ORIGIN` (just `(self)` on both with one origin).

## OAuth Provider Setup

Callback URLs are `https://<your host>/api/1/auth/social/complete/<backend>/`, trailing slash included. The table in
the [README](../README.md#authentication-providers) lists every provider's variables.

### GitHub

1. Go to https://github.com/settings/developers and create an OAuth App
2. Authorization callback URL: `https://tabby.example.com/api/1/auth/social/complete/github/`
3. Set `SOCIAL_AUTH_GITHUB_KEY` and `SOCIAL_AUTH_GITHUB_SECRET`

The login asks for `read:user` and `user:email`; email addresses are read from `/user/emails`, and only a verified
primary address is used to match an existing account.

### GitLab

1. Create an application at https://gitlab.com/-/profile/applications (or your own instance) with the `read_user`
   scope
2. Redirect URI: `https://tabby.example.com/api/1/auth/social/complete/gitlab/`
3. Set `SOCIAL_AUTH_GITLAB_KEY`, `SOCIAL_AUTH_GITLAB_SECRET`, and `SOCIAL_AUTH_GITLAB_API_URL` for a self-hosted
   GitLab

### Google

1. Create an OAuth 2.0 Client ID at https://console.cloud.google.com/apis/credentials
2. Authorized redirect URI: `https://tabby.example.com/api/1/auth/social/complete/google-oauth2/`
3. Set `SOCIAL_AUTH_GOOGLE_OAUTH2_KEY` and `SOCIAL_AUTH_GOOGLE_OAUTH2_SECRET`

Google accounts are now keyed by their `sub` instead of the email address. Existing rows are rewritten at each
user's first login, so nobody gets a second account.

### Microsoft (any account)

1. Register an app at https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps, supported account types "any
   organizational directory and personal Microsoft accounts"
2. Redirect URI (Web): `https://tabby.example.com/api/1/auth/social/complete/microsoft-graph/`
3. Set `SOCIAL_AUTH_MICROSOFT_GRAPH_KEY` and `SOCIAL_AUTH_MICROSOFT_GRAPH_SECRET`

### Azure AD (single tenant)

1. Register an app, supported account types "Accounts in this organizational directory only"
2. Redirect URI (Web): `https://tabby.example.com/api/1/auth/social/complete/azuread-tenant-oauth2/`
3. Create a client secret, and note the Directory (tenant) ID from the Overview page
4. Set `SOCIAL_AUTH_AZUREAD_TENANT_OAUTH2_KEY`, `_SECRET` and `_TENANT_ID`

The login uses the tenant's v1 endpoints, as the Django version did, but asks for a Microsoft Graph token instead
of the retired Azure AD Graph. For group-based roles, add a `groups` claim to the ID token under Token
configuration.

### Auth0

1. Create a Regular Web Application
2. Allowed Callback URL: `https://tabby.example.com/api/1/auth/social/complete/auth0/`
3. Set `SOCIAL_AUTH_AUTH0_DOMAIN` (`your-tenant.auth0.com`), `SOCIAL_AUTH_AUTH0_KEY` and `SOCIAL_AUTH_AUTH0_SECRET`
4. For group-based roles, add the groups to the ID token with an Action under a namespaced claim and set
   `SOCIAL_AUTH_AUTH0_GROUPS_CLAIM` to that claim's name

### Generic OpenID Connect

Works with Keycloak, Authentik, Authelia, Dex, Okta and any other OIDC provider that publishes discovery metadata.

1. Create a confidential client with the authorization code flow
2. Redirect URI: `https://tabby.example.com/api/1/auth/social/complete/oidc/`
3. Set `SOCIAL_AUTH_OIDC_OIDC_ENDPOINT` to the issuer (the URL before `/.well-known/openid-configuration`, e.g.
   `https://sso.example.com/realms/main` for Keycloak or `https://authentik.example.com/application/o/tabby/`),
   plus `SOCIAL_AUTH_OIDC_KEY` and `SOCIAL_AUTH_OIDC_SECRET`
4. Optional: `SOCIAL_AUTH_OIDC_NAME` for the button text, `SOCIAL_AUTH_OIDC_GROUPS_CLAIM` if groups aren't in
   `groups`

The discovery document's `issuer` must equal `SOCIAL_AUTH_OIDC_OIDC_ENDPOINT` (a trailing slash aside), as OIDC
Discovery requires; a mismatch fails the login with an error in the log. Only keys marked for signing (`use` `sig` or
absent) whose algorithm fits the ID token's are used, so a JWKS that also lists encryption keys (Keycloak's) works.

Generic OIDC never worked on the Django version, so there are no old accounts to match.

#### Forgejo and Codeberg

Tested with Forgejo 13. Codeberg runs Forgejo, and Gitea's provider is the one Forgejo's came from, so both should
work the same way, but neither has been tried.

1. In Forgejo, **Settings → Applications → Manage OAuth2 applications** (an organisation's or the site
   administrator's settings work too): create an application with the redirect URI
   `https://tabby.example.com/api/1/auth/social/complete/oidc/`, and keep it confidential
2. `SOCIAL_AUTH_OIDC_OIDC_ENDPOINT` is the instance's root URL, e.g. `https://codeberg.org` or
   `https://forgejo.example.com`; its discovery document is at `/.well-known/openid-configuration`
3. `SOCIAL_AUTH_OIDC_KEY` and `SOCIAL_AUTH_OIDC_SECRET` are the application's client ID and secret, and
   `SOCIAL_AUTH_OIDC_NAME=Codeberg` (or `Forgejo`) labels the button

Tabby asks for `openid profile email`, so Forgejo sends no `groups` claim and roles can't match its teams.

### Accounts and email addresses

A provider login that matches no linked account is attached to an existing user only when the provider says the
email address is verified, and only when exactly one user has it. Otherwise the login shows "contact your
administrator" instead of guessing; an administrator can then link or merge the accounts.

## Forward-Auth Login

Behind a proxy that does the login itself (Authelia, Authentik's proxy outpost, oauth2-proxy), Tabby can take the
user the proxy names instead of showing its own login. It is off unless both variables are set:

- `TRUSTED_PROXIES`: the proxy's addresses or CIDR blocks, as the server sees them (the TCP peer, not
  `X-Forwarded-For`), e.g. `172.18.0.0/16` for a Docker network
- `FORWARD_AUTH_HEADER`: the header carrying the user, e.g. `Remote-User` (Authelia), `X-authentik-username`
  (Authentik) or `X-Forwarded-User` (oauth2-proxy)

**The trust model.** The header is believed only on a connection whose peer address is in `TRUSTED_PROXIES`; from
anyone else it is dropped unread. So:

- **Nothing but the proxy may reach the server** from an address in that list. Publish the port on an internal
  network only, and keep the list as narrow as the proxy's own addresses. `0.0.0.0/0` would let anyone name anyone.
- **The proxy must replace the header, never pass a client's copy on.** Authelia, Authentik and oauth2-proxy set
  it from their own answer; check custom setups. A request with two copies is treated as anonymous.
- **The value is an account key, not a name.** It is stored as a `forward-auth` login (`provider = forward-auth`,
  `uid` = the value) like any other provider, so the [duplicate-account rules](#accounts-and-email-addresses)
  apply. It is never matched to an existing user by email address or username: the first time a value is seen, a
  new user is created. To give an existing user their proxy login, merge the new account into theirs after their first
  proxy login (`tabby user merge <new> <existing>`). Pick a header whose value never changes for a person (the
  username, not a display name), since a new value is a new account.
- **It names who is here.** When the header names someone other than the session's user, the session switches to
  them; a disabled account gets no session at all. Logging out of Tabby only lasts until the next request through
  the proxy; log out at the proxy instead.
- **CSRF stays on.** Session writes still need the `XSRF-TOKEN` cookie echoed in `X-XSRF-TOKEN`, which the UI does.

**The desktop app's config sync must get past the proxy's login.** It sends its sync token
(`Authorization: Bearer ...`) to `/api/1/configs` and `/api/1/user` and can't answer a login page. Let those paths
through without the proxy's login; the token alone authenticates them, and a token always wins over the header.
Authelia (in `access_control.rules`, above the rule for the site):

```yaml
- domain: tabby.example.com
  resources:
    - '^/api/1/(configs|user)([/?].*)?$'
  policy: bypass
```

In Authentik, add the same regex to the proxy provider's **Unauthenticated Paths**. With nginx's `auth_request`,
give those paths a `location` without it, and set the header from the auth answer, replacing the client's:

```nginx
auth_request_set $user $upstream_http_remote_user;
proxy_set_header Remote-User $user;
```

`TRUSTED_PROXIES` also changes how [anonymous gateway limits](#gateway-access-and-limits) and local login lockouts
find the client: the rightmost `X-Forwarded-For` hop that isn't a trusted proxy, and only on a trusted peer's request.
`X-Forwarded-Host` and `X-Forwarded-Proto` are likewise read only from a trusted peer (see [Reverse Proxy
Configuration](#reverse-proxy-configuration)).

Groups from the proxy aren't read yet, so roles can't match them; generic OIDC can, if you need that.

## Administrators

The Django admin is gone. Staff users get the admin zone at `/admin`; everything is also available from the CLI:

```bash
docker compose exec tabby tabby user set-staff <username> true --superuser   # the first administrator
docker compose exec tabby tabby user list --q alice
docker compose exec tabby tabby audit --since 7d
```

Existing `is_staff` and `is_superuser` flags carry over. Only a superuser can change staff flags or roles, or act on
another staff or superuser account at all (flags, gateway, token, logins, configs, role grants, merge, delete);
plain staff manage regular users and their own account. Admin actions accept a browser session only, never a sync
token, and every change writes an audit entry.

## Local Password Login

Without an identity provider, set `LOCAL_LOGIN=1` and the login page gains a username and password form. There is
no sign-up: a superuser creates each account and sets its password, from the CLI or the user's page in the admin
zone (which also lists **New user** while local login is on).

```bash
docker compose exec tabby tabby user create alice --email alice@example.com
docker compose exec -it tabby tabby user set-password alice     # prompts twice; never pass it as an argument
echo "$PASSWORD" | docker compose exec -T tabby tabby user set-password alice   # scripts: first line of stdin
docker compose exec tabby tabby user clear-password alice
```

Passwords need at least 12 characters and are stored as argon2id hashes in `app_user.password`. Setting one ends
the user's browser sessions; every change is in the audit log (`user.create`, `user.set_password`,
`user.clear_password`), never the password itself. Existing provider accounts can be given a password too, and keep
their provider logins.

A user always keeps one way in. While `LOCAL_LOGIN` is on, a user with a password may disconnect their last provider
login (in Settings, or `tabby user unlink` and the admin zone); with it off, or without a password, the last link is
refused. Clearing a password is refused while the user has no provider link left: link one first, or delete the user.

Failed logins are limited per account and per client address (5 and 20 free failures, then a lockout that starts at
30 seconds and doubles up to an hour). Behind a proxy the address comes from `X-Forwarded-For` as for the gateways,
so the proxy must set it. The counts live in each server process: with several replicas each keeps its own, and a
restart clears them. A locked-out user waits it out; there is no unlock command.

For SSO or groups for roles, run a small identity provider (Authelia, Dex, Kanidm) and use
[generic OpenID Connect](#generic-openid-connect) instead. For a second step on top of passwords, see below.

## Two-Step Login

Any user can turn on two-step login in Settings, whatever way they log in: after the password, the provider or the
proxy, the login page asks for a code before the session is signed in. The codes come from:

- **An authenticator app** (TOTP: Aegis, Google Authenticator, 1Password, ...), set up by scanning a QR code.
- **Email**, when the server can send mail and the account has an address. Codes last 10 minutes, take 5 guesses,
  and can be resent once a minute.
- **Recovery codes**, ten one-time codes shown once when the first step is turned on, for a lost device.

Email codes need a mail relay:

```bash
SMTP_URL=smtps://user:password@mail.example.com:465     # or smtp://mail.example.com:587?tls=required
SMTP_FROM=Tabby <tabby@example.com>
```

`SMTP_URL` holds the relay's password: keep it in `.env` or the chart's Secret (`mail.smtpUrl`), never in a values
file you commit. Without it, the authenticator app and recovery codes still work.

Wrong codes are limited twice over: per account and client address in each process, as for local login, and per
account in the database (5 free, then 30 seconds doubling to an hour), which also covers the codes Settings asks
for before turning a step off. Each authenticator code works once.

Authenticator secrets are encrypted with a key derived from `SECRET_KEY`. **Changing `SECRET_KEY` makes every
authenticator unreadable**: users then log in with a recovery code or an email code, or an administrator resets
them. A user who lost their device and their recovery codes is reset by a staff member in the admin zone (the
user's page, **Reset two-step login**) or from the CLI; either logs them out everywhere and writes `user.reset_mfa`
to the audit log:

```bash
docker compose exec tabby tabby user reset-mfa alice
```

The desktop app's sync token is not a login and never asks for a code: treat it like a password, and regenerate
it if it leaks. If your proxy or identity provider already asks for a second step, users need not turn this on
too.

## Roles and Connection Limits

The number of simultaneous connections a user may open now comes from roles. A user holds the default role, every
role whose rules match them, and roles granted by hand; the most generous limit wins.

On first start, when no roles exist, the server seeds them from the environment so nothing changes:

- With `GITHUB_ELIGIBLE_SPONSORSHIPS` set: "Everyone" (3 connections, the default) and "Sponsor" (unlimited, for a
  sponsorship of one of those accounts at `GITHUB_SPONSORS_MIN_PAYMENT` USD a month or more). Each sponsorship's
  own tier price counts, not the user's total across all sponsorships.
- Otherwise: "Everyone", unlimited.
- An "Unlimited" role, granted to every user with `force_pro` set.

After that the two variables are ignored (the log says so), and roles are managed in the admin zone or with
`tabby role`:

```bash
tabby role list
tabby role add Power --max-connections 20 --upgrade-text "Ask IT to add you to tabby-power-users"
tabby role rule add Power oidc-group --provider oidc --group tabby-power-users
tabby role rule add Sponsor github-sponsor --accounts youraccount --min 5
tabby role grant alice Power
tabby role explain alice          # roles, why, and the effective limit
```

Rule kinds: `github-sponsor`, `oidc-group`, `staff`, `logged-in`. The limit counts open connections through the
shared gateways, and the server enforces it ([Gateway access and limits](#gateway-access-and-limits)); the page
asks first, so it can show the role's upgrade text. A user's own gateway from Settings isn't limited.

### Groups from LDAP

Tabby Web doesn't talk to LDAP. Put an OIDC provider in front of the directory and let it put the groups in the ID
token:

- **Keycloak:** add an LDAP user federation with a group mapper, then a "Group Membership" mapper on the client
  (claim name `groups`, full group path off).
- **Authentik:** add an LDAP source with group sync; the default `profile` scope mapping already includes `groups`.

Groups are read at each login, so a change in the directory takes effect at the user's next login.

## Shared Profiles

An administrator can give people ready-made connections. They appear in the Tabby app's **Shared** folder, and who
gets which depends on their roles, so with [groups from LDAP](#groups-from-ldap) a directory group can decide it.
Superusers manage them in the admin zone under **Shared profiles**, or from the command line:

```bash
tabby profile add Bastion --host bastion.example.com
tabby profile add Database --host db.internal --user postgres --jump-host Bastion --role DBA
tabby profile add Switch --type telnet --host switch.example.com --role Network
tabby profile share Database Ops
tabby profile list
```

- The types are `ssh`, `telnet` and `websocket`. `--option NAME=VALUE` sets another option by its name in Tabby's
  config; passwords, private keys, scripts and commands are refused. Each person logs in as themselves, and without
  `--user` an SSH profile asks for the user name.
- A profile is for connecting only. People can duplicate one into their own config, but not change it.
- A jump host has to be a shared profile too. People who get the profile also get its jump hosts, whatever their
  roles.
- **The default role covers visitors who aren't logged in.** Give it a profile only if anyone who can open the page
  may know the host and user name in it.
- Sharing a profile isn't access control: it lists a connection. What a person can reach is up to the gateway and
  the server.
- Changes show after the page is reloaded, and group changes after the next login. The desktop app doesn't show
  shared profiles.

## The Tabby App

The image carries the Tabby app it was built with (the repository's `frontend/` and `plugins/` at the same commit,
built by `webapp/`); a new app version is a new image. There is nothing to install, and `APP_DIST_STORAGE` and `NPM_REGISTRY` are ignored with a
warning. An old `app-dist` volume can be removed.

SSH runs in the browser: the app loads its SSH client, about 700 kB of gzipped WebAssembly
(`/tabby-app/assets/tabby_ssh_web_bg-*.wasm`), on the first SSH connection. If you put a Content Security Policy in
front of `/tabby-app/` or `/terminal`, its `script-src` must allow `'wasm-unsafe-eval'`, or SSH connections fail with a
WebAssembly compile error; the `connect-src` must allow the gateways' `wss://` URLs, as for Telnet. A proxy that
compresses responses should include `application/wasm`.

For a terminal and nothing else, as in a kiosk or another page's frame, open `/?kiosk`: the page drops its
notices and the app lays out as in fullscreen, without its tab bar (unless **Show tabs in fullscreen mode** is on in
its tab settings). Logging in, the configs and settings stay in the app's Tabby Web settings tab.

## Connection Gateway

For SSH and Telnet you need a connection gateway, which turns the browser's WebSocket into a TCP connection.
[Run one](#running-a-gateway) with the same binary or image. Users can enter their own gateway in Settings, or an
administrator registers shared ones:

```bash
tabby gateway add gw.example.com --port 1234 --admin-port 1235
tabby gateway list
```

### Running a Gateway

`tabby gateway serve` is a gateway. It needs no database and none of the server's settings. It replaces
[tabby-connection-gateway](https://github.com/Eugeny/tabby-connection-gateway) with the same protocol, options and
`TABBY_AUTH_TOKEN`, so gateways of either kind work with Tabby Web and a command line carries over. Unlike the
original, it ends the server's connection when the page goes away, and the page's when the server hangs up.

**For users to enter in Settings**, give it a token:

```bash
docker run -d --name tabby-gateway --no-healthcheck -p 9000:9000 -e TABBY_AUTH_TOKEN="$(openssl rand -hex 32)" \
    ghcr.io/silentspud/tabby/web tabby gateway serve --host 0.0.0.0 --token-auth
```

The address is `ws://<host>:9000`. A page on `https://` can only open `wss://`: put the gateway behind your reverse
proxy, or pass `--certificate` and `--private-key`. The Compose files have it as the `gateway` profile.

**For a shared gateway**, Tabby Web asks its admin port for a one-time token per connection, and both sides prove who
they are with certificates. One private CA can sign both (OpenSSL 3; `gateway` is the name Tabby Web reaches it by):

```bash
new="-newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650"
openssl req -x509 $new -subj "/CN=Tabby gateway CA" -keyout ca.key -out ca.pem
openssl req -x509 $new -CA ca.pem -CAkey ca.key -subj "/CN=gateway" -addext "subjectAltName=DNS:gateway" \
    -addext "basicConstraints=critical,CA:FALSE" -addext "extendedKeyUsage=serverAuth" -keyout gateway.key -out gateway.pem
openssl req -x509 $new -CA ca.pem -CAkey ca.key -subj "/CN=tabby-web" \
    -addext "basicConstraints=critical,CA:FALSE" -addext "extendedKeyUsage=clientAuth" -keyout client.key -out client.pem
```

```bash
tabby gateway serve --host 0.0.0.0 --admin-host 0.0.0.0 --admin-port 9001 \
    --admin-ca ca.pem --admin-certificate gateway.pem --admin-private-key gateway.key
```

Give Tabby Web `CONNECTION_GATEWAY_AUTH_CA=ca.pem`, `_CERTIFICATE=client.pem` and `_KEY=client.key`, then register and
check it:

```bash
tabby gateway add gateway --port 9000 --admin-port 9001 --insecure   # plain ws:// to port 9000
tabby gateway probe 1
```

- `--insecure` suits a private network between the two. Otherwise pass the gateway `--certificate` and
  `--private-key` as well, and leave it out. Keep `ca.key` somewhere else.
- In the image the gateway runs as uid 1000, which must be able to read its key.
- With the Helm chart, put `ca.crt`, `tls.crt` and `tls.key` in a Secret and set `gatewayServer.enabled` and
  `gatewayServer.adminSecret`. The Service is `<release>-tabby-web-gateway`: use that name in the certificate.
- Run one process per registered gateway: a one-time token is known only to the process that was given it, for two
  minutes.

**What it may reach.** A gateway connects to any address it can, including services on its own machine and network.
`--block` refuses addresses and `--allow` permits only those given; both take addresses, CIDR blocks and `private`
(loopback, link-local and private networks), repeated or separated by commas, and `--block` wins. Names are checked
by the addresses they resolve to. For people you don't fully trust, start with `--block private`. Behind NAT64 or a
proxy that maps public addresses to internal ones, enforce it in the network too.

### Gateway TLS

Tabby Web connects to a gateway's admin port to get a token for each user. That connection is now verified:
the gateway's certificate must chain to `CONNECTION_GATEWAY_AUTH_CA` if set, or to the system roots otherwise, and
must match the gateway's hostname. The Django version checked neither, so anyone on the path could pose as a
gateway and collect tokens.

- Gateway certificate from a public CA: nothing to do.
- Self-signed or private CA: mount the CA file and set `CONNECTION_GATEWAY_AUTH_CA=/certs/ca.pem`. Make sure the
  certificate's names include the host you registered.
- Client certificate auth: `CONNECTION_GATEWAY_AUTH_CERTIFICATE` and `CONNECTION_GATEWAY_AUTH_KEY`, as before.
- To keep an old setup working while you fix its certificates: `CONNECTION_GATEWAY_TLS_INSECURE=1`. The server
  logs a warning at every start.

All three files must exist when the server starts. A gateway that doesn't answer within 5 s is skipped and the next
one is tried.

### Gateway access and limits

Connections through the shared gateways run through this server. `POST /api/1/gateways/choose` picks a
gateway, hands it a client token over the admin port, and answers the browser with a one-time relay ticket; the
browser then opens a WebSocket to `/api/1/gateways/connect`, and the server connects to the gateway's public port
and relays the connection, giving the gateway the token itself. **The gateway token never reaches the browser**,
so no connection to a shared gateway can bypass the server.

What this means for a deployment:

- **The server must reach each gateway's public port** (`--port`), not just its admin port. Browsers no longer
  need to reach the gateways at all. A `secure` gateway's certificate is checked against the system roots and
  `CONNECTION_GATEWAY_AUTH_CA` if set, with hostname checks; `CONNECTION_GATEWAY_TLS_INSECURE=1` skips that too.
- **The reverse proxy must pass WebSocket upgrades** for `/api/1/gateways/connect` and keep them open while
  idle: the [nginx example](#nginx) does, with a `proxy_read_timeout` well above nginx's 60 s default, which would
  drop idle SSH sessions; Traefik and Caddy do by default.
- **Traffic goes through the server.** SSH is end-to-end encrypted between the browser and the SSH server, so the
  relay only sees ciphertext; Telnet was already plain text on the gateway.

Choosing needs a signed-in user (`CONNECTION_GATEWAY_REQUIRE_LOGIN`, on by default): **visitors who aren't logged
in can still open the terminal, but can't connect over SSH or Telnet until they log in.** Users with their own
gateway in Settings connect to it directly and don't use the relay. Set `CONNECTION_GATEWAY_REQUIRE_LOGIN=0` to let
anonymous visitors use the shared gateways again, as Django did; the server logs a warning at startup.

The server enforces, per user (per client IP for anonymous visitors):

- **The [connection limit](#roles-and-connection-limits) on open connections.** A connection counts from the
  ticket until it closes; a ticket nobody uses stops counting after 30 s. Past the limit, `choose` answers
  `429 Too Many Requests` and the terminal shows the reason.
- **At most 20 requests a minute**, whatever the user's role: `429` with `Retry-After`.

The counts live in memory: each server process keeps its own, and a restart clears them (and drops the relayed
connections). Behind several server processes, send each user to one of them (sticky sessions), or a user gets the
limit once per process. For anonymous visitors the client IP is the peer address, or the last `X-Forwarded-For`
hop when the peer is a loopback or private address (a reverse proxy). With `TRUSTED_PROXIES` set, it is the rightmost
`X-Forwarded-For` hop that isn't a trusted proxy, and the header is read only from a trusted peer.

## Upgrading to the Non-Root Image

Images from this release on run the server as the `tabby` user (uid 1000) and listen on **8080** instead of 80.

- **Port.** Point whatever reaches the container at 8080: `ports: - "9090:8080"` in compose, the proxy's upstream
  (`http://tabby:8080` for Traefik), a Kubernetes Service's `targetPort`. Remove `PORT=80` from the environment;
  the old compose files set it. If you keep it, the server still binds port 80: `tabby` keeps the one capability
  that needs.
- **SQLite on a volume.** Nothing to do. Started as root (the default), the container gives the database file, its
  `-wal`/`-shm` files and its directory to `tabby` before the server starts, and logs what it changed. A database in
  `/app` or another image directory isn't moved; put it on a volume such as `/data`. If you start the container
  with `--user`, `chown -R 1000:1000` the volume first.
- **Gateway TLS files** (`CONNECTION_GATEWAY_AUTH_*`) that only root can read are copied to a `tabby`-readable
  place inside the container at start, with a log line; or make them readable by uid 1000.
- **Compose samples** read the MariaDB root password from `DB_PASSWORD` in `.env` instead of the old `123`. An
  existing database volume keeps the password it was created with: set `DB_PASSWORD=123` to go on as before, or
  change it in MariaDB first (`ALTER USER 'root'@'%' IDENTIFIED BY '...'`) and set the new one.
- `docker compose exec tabby tabby ...` runs the command as `tabby` automatically. `docker compose exec tabby sh`
  still opens a root shell.

## Upgrading from the Django Version

The Rust server uses the same database, tables and rows. Plan for a short downtime.

### What users notice

- **Everyone is logged out once.** Django sessions can't be read by the new server. Sync tokens are not affected,
  so desktop apps keep syncing.
- Sync tokens can no longer be edited, only regenerated. They are stored hashed, so Settings can't show the current
  one: a new token is shown once, when it's generated.
- Anonymous visitors can't connect over SSH or Telnet through the shared gateways until they log in (see
  [Gateway access and limits](#gateway-access-and-limits)).
- See the [release notes](RELEASE_NOTES.md) for the full list.

### Before the upgrade

1. **Back up the database.**
2. Check the environment:
   - Set `SECRET_KEY` (or keep `DJANGO_SECRET_KEY`).
   - `DEBUG=False` used to turn debug **on**. It is now off; only `1`, `true`, `yes` or `on` enable it.
   - Remove `DOCKERIZE_ARGS`, `GA_ID` and `GA_DOMAIN` (they're ignored with a warning).
   - If gateways use self-signed certificates, set `CONNECTION_GATEWAY_AUTH_CA` or
     `CONNECTION_GATEWAY_TLS_INSECURE=1` (see [Gateway TLS](#gateway-tls)).
   - Remove `APP_DIST_STORAGE`, `NPM_REGISTRY` and the `app-dist` volume: the image serves its own Tabby app.
   - Remove `ALLOW_TABBY_SH_EMBED` (ignored with a warning): this fork never trusts `https://tabby.sh`.
   - Anonymous visitors can no longer connect through the shared gateways; set
     `CONNECTION_GATEWAY_REQUIRE_LOGIN=0` to keep allowing it (see
     [Gateway access and limits](#gateway-access-and-limits)).
   - `GITHUB_ELIGIBLE_SPONSORSHIPS`/`GITHUB_SPONSORS_MIN_PAYMENT` are read once to seed roles.
3. Run the new image against a copy of the database and look for duplicate accounts:

   ```bash
   docker compose run --rm tabby tabby migrate
   docker compose run --rm tabby tabby user duplicates --dry-run
   ```

   It lists pairs that share a verified email or a name on the same provider, with a suggested survivor and what a
   merge would move.

### The upgrade

```bash
docker compose stop tabby
docker compose pull tabby        # or: git pull && docker compose build tabby
docker compose up -d tabby
docker compose logs tabby
```

The first migration adopts the Django schema: on a database Django migrated it only records itself. The rest add
tables and indexes (`tabby_session`, roles, `tabby_admin_audit`, a unique index on `config_sync_token`) and change
no Django table, apart from regenerating sync tokens that collide (rare).

### After the upgrade

1. Make an administrator: `tabby user set-staff <name> true --superuser`.
2. Merge duplicates, newest into oldest unless the report suggests otherwise:

   ```bash
   tabby user merge <loser> <survivor> --dry-run
   tabby user merge <loser> <survivor>
   ```

   Configs and social links move to the survivor, which keeps its sync token. The loser's token stops working;
   the command prints it so you can tell that user.
3. Once `tabby user duplicates` is empty, add the unique email index, which stops new duplicates:

   ```bash
   tabby user email-index --check
   tabby user email-index
   ```

4. Check roles: `tabby role list` and `tabby role explain <user>`.

### Rollback

The new migrations add tables, columns and indexes, so the previous Django image runs on the same database for one
release. Stop the new container and start the old image; everyone is logged out once more. Local login passwords
(`LOCAL_LOGIN`) stay in `app_user.password`, but Django has no password login, so accounts that only had a password
can't log in until you move forward again. Changes made in between
(new users, configs, merges) are kept, but roles, sessions and the audit log are invisible to Django. Django
knows nothing of two-step login either: after a rollback users log in with their provider alone. Sync tokens
are the exception: they are stored hashed now (m0007), which can't be undone, so after a rollback **every desktop
app stops syncing** until its user copies the token Django shows in Settings (Django shows the stored value, and
accepts it as the token). Moving forward again keeps such tokens working; each is hashed at its first use. Drop the
email index before rolling back if a Django login could create a user whose email differs from another only in
case.

## Troubleshooting

### Login, saving or deleting fails behind a proxy

Check the proxy headers first. A 403 on every write from the UI (`CSRF Failed: Origin checking failed`), an OAuth
`redirect_uri` with `http://` or the internal host, or a session cookie that doesn't stick over HTTPS all mean the
server isn't getting `X-Forwarded-Host` and `X-Forwarded-Proto` from the proxy. With `TRUSTED_PROXIES` set, they also
mean the proxy's address isn't in it, as the pod or container sees it. See [Reverse Proxy
Configuration](#reverse-proxy-configuration).

### The server exits at startup

The log names the variable: `SECRET_KEY is invalid` (set one, or enable `DEBUG` for local work only),
`DATABASE_URL is required`, or a `CONNECTION_GATEWAY_AUTH_*` file that doesn't exist inside the container.

### No login buttons

No provider has all its variables set (and `LOCAL_LOGIN` is off):

```bash
docker compose exec tabby printenv | grep SOCIAL_AUTH
curl http://localhost:9090/api/1/auth/providers
```

### Database connection errors

The server retries for 60 s, logging `database not reachable yet`. After that:

```bash
docker compose ps db
docker compose logs db
docker compose exec tabby tabby migrate
```

### OAuth callback errors

`redirect_uri mismatch` means the URL the server sent differs from the one registered: check the callback is
`https://YOUR_DOMAIN/api/1/auth/social/complete/<backend>/`, trailing slash included, and that the proxy sends
`X-Forwarded-Proto` and `X-Forwarded-Host`.

### "Contact your administrator" at login

The provider account matches no linked account, and its email is unverified or belongs to more than one user. Link
or merge the accounts with `tabby user`.

### Gateway errors after upgrading

A certificate or hostname error in the log means the gateway's certificate doesn't verify any more: see
[Gateway TLS](#gateway-tls). `tabby gateway list` shows what's registered.

### The terminal stays blank

- The image was built without the app (the page says so): `docker compose exec tabby ls /app/site/tabby-app`; rebuild
  it from a full checkout of the repository (`docker compose build` in `web/`; the build context is the root).
- Mixed content (HTTP/HTTPS) or a proxy that drops the WebSocket upgrade: check the browser console.
- A gateway the page's policy doesn't allow: the console says `Refused to connect`; add it to
  `CSP_GATEWAY_SOURCES`. A WebSocket terminal profile that is refused needs its server in `CSP_WEBSOCKET_SOURCES`.
- With `APP_ORIGIN`: `Refused to frame` means `SITE_ORIGIN` isn't the site's origin exactly as the browser sees it
  (scheme, host and port), or the proxy doesn't send the terminal's hostname to the server.
