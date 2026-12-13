# mosh

SSH profiles can connect with [mosh](https://mosh.org) (upstream request: Eugeny/tabby#593). The option is under
**Advanced → Use mosh** and is hidden in Tabby Web: a browser cannot send UDP.

## How it works

1. Tabby logs in over SSH as usual: host keys, password, keys, agent and keyboard-interactive all work, as do
   jump hosts and proxies.
2. It runs one exec request, like mosh's wrapper script does:

   ```sh
   sh -c '[ -n "$SSH_CONNECTION" ] && printf "\nMOSH SSH_CONNECTION %s\n" "$SSH_CONNECTION"; exec mosh-server new -s -c 256 -l LANG=…'
   ```

   A profile's remote command is appended as `-- "$SHELL" -c '<command>'`.
3. It reads `MOSH CONNECT <port> <key>` from the output and drops its reference to the SSH connection.
4. It starts the local `mosh-client <ip> <port>` in a pty with the key in `MOSH_KEY`. The IP is the one the SSH
   socket reached; behind a jump host or proxy it is the server's address from `$SSH_CONNECTION` (mosh's
   `--experimental-remote-ip=remote`), which fails if that address is not reachable from here.

The key is never logged; bootstrap errors show mosh-server's output with the `MOSH` lines removed.

mosh-client is looked up before mosh-server is started, so a missing client doesn't leave a server waiting.
Install it with the distribution's `mosh` package, `brew install mosh` on macOS, and on Windows from MSYS2
(`pacman -S mosh`) or Cygwin, then set **mosh-client path** to e.g. `C:\msys64\usr\bin\mosh-client.exe`.

SFTP, port forwarding and working-directory tracking are not offered in a mosh tab: the SSH connection is gone
once mosh-client runs.

## Why the system mosh-client and not a Rust SSP client

| | System `mosh-client` (chosen) | SSP client in Rust |
| --- | --- | --- |
| Work | One exec request, a parser and a pty spawn | UDP transport, AES-128-OCB, SSP state sync, the protobuf messages, and a terminal emulator for the server's framebuffer diffs |
| Speculative local echo | mosh's own, as users know it | Would have to be rebuilt; the core of mosh's value |
| Compatibility | Whatever mosh-server the host runs; tracked by the mosh project | Has to follow mosh's wire format and quirks ourselves |
| Maintenance | The bootstrap command and its parser | A second terminal implementation and a crypto protocol to keep secure |
| Setup | User installs mosh-client (awkward on Windows) | Nothing to install |
| Tabby Web | No (UDP) | No (UDP) |

mosh renders the remote screen itself and sends diffs, so an SSP client would also need its own terminal state
machine next to xterm.js. The cost is out of proportion to the gain; installing mosh-client is the price.
