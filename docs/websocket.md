# WebSocket terminals

A WebSocket profile attaches a terminal tab to a shell or console that a server offers over a WebSocket, the way
xterm.js's [`@xterm/addon-attach`](https://github.com/xtermjs/xterm.js/tree/master/addons/addon-attach) does in a
web page. Unlike the addon, the connection is a normal Tabby session, so the output goes through the same
processing as SSH or telnet: highlighting, search, secondary verification, login scripts, reconnecting and tab
recovery all work.

Create one from **Profiles → New → WebSocket terminal** (or the ttyd and Kubernetes templates), or type a
`ws://` or `wss://` URL into quick connect: it opens a raw connection whichever quick connect provider was
picked.

## Protocols

| Mode | Subprotocol | Messages |
| --- | --- | --- |
| Raw (xterm.js attach) | none, or what you enter | Text and binary messages are both terminal output (text as UTF-8). Keystrokes go as text messages, or as binary ones if bytes aren't UTF-8 (a ZMODEM upload) or you choose *Binary messages*. There is no resize message. |
| ttyd | `tty` | The first message is `{"AuthToken","columns","rows"}`; then `0` + input and `1` + `{"columns","rows"}` from Tabby, `0` + output and `1` + window title from ttyd. Use ttyd's `/ws` URL. |
| Kubernetes exec / attach | `v5.channel.k8s.io`, `v4.channel.k8s.io`, `channel.k8s.io` | One stream index byte per message: 0 stdin, 1 stdout, 2 stderr, 3 status, 4 resize (`{"Width","Height"}`). Use an `exec` or `attach` URL of the API server with `stdin=true&stdout=true&tty=true`. |

Example URLs:

```
ws://localhost:7681/ws
wss://k8s.example.com:6443/api/v1/namespaces/default/pods/web-0/exec?container=app&command=sh&stdin=true&stdout=true&tty=true
```

## Authentication

The credential (a token, or `user:password`) is kept in the vault when it's enabled, otherwise in the system
keychain, keyed by the URL without its query. It is never written to the config. In Tabby Web there is no keychain,
so it's only kept with the vault.

- **Raw:** in the query string (`?token=...`, the parameter name is yours), as an extra subprotocol, or (desktop
  only) as an `Authorization: Bearer` or `Basic` header.
- **ttyd** (`ttyd -c user:password`): enter `user:password`. Tabby sends it as ttyd's `AuthToken` and, in the desktop
  app, as Basic auth on the handshake, which ttyd checks as well.
- **Kubernetes:** a bearer token, sent as the `base64url.bearer.authorization.k8s.io.<token>` subprotocol, which
  the API server accepts from browsers too.

Browsers can't set headers on a WebSocket, so in Tabby Web only the query string and subprotocols carry
credentials. A ttyd started with `-c` can't be reached from a browser for that reason; put a proxy that does the
authentication in front of it.

## Desktop and Tabby Web

**Desktop:** the socket is opened by the app (`ws_connect`, `crates/tabby-ws`), not by the web view. That allows:

- extra handshake headers (`Name: value` per line; don't put secrets there, they're saved as they are);
- protocol pings every *Ping interval* seconds (30 by default, 0 for none), so idle sessions survive proxies;
- `wss` certificates checked against the system's trusted certificates, as the rest of the app does. For a
  self-signed certificate, add it (or its CA) to the system's trust store. *Accept any certificate* skips the
  check for one profile; anyone on the path can then read and change the session.

The web view's Content Security Policy is unchanged.

**Tabby Web:** the browser opens the socket itself. It can't send headers or pings (the browser answers the
server's pings), and certificates are the browser's business. The terminal's `connect-src` takes
`CSP_GATEWAY_SOURCES` (any `ws:`/`wss:` by default); a server that narrows it must also list the WebSocket servers
its users connect to. A Tabby Web served over HTTPS can only reach `wss://` URLs (mixed content).

## Connection states

The terminal shows *Connecting*, *Connected* (with the subprotocol the server chose), and how the connection ended:
the close code and reason, an error, or the command's exit status for Kubernetes. What happens next follows the
profile's *When a session ends* setting, as for SSH and telnet; **Reconnect** in the toolbar starts over.
