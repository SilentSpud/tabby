# Config sync

Settings → Config sync keeps the config of several machines in one config on a sync server: Tabby Web
(`web/`), upstream's tabby-web, or a folder on a [WebDAV server](#webdav). The synced document is `config.yaml` without its `configSync` section, plus
the data plugins keep outside it (`ConfigSyncPartProvider`, such as the [highlighting rules](highlighting.md)
under `highlighting`). The hotkeys, appearance, vault and each plugin part can be left out under Advanced; a part
that is left out keeps its remote copy on upload and its local copy on download.

## Per-setting sync

Once a machine has synced with a config, automatic sync sends only what it changed, setting by setting, and merges
what other machines changed instead of overwriting it:

- **Upload** (after each local change). The local document is compared with the *sync base*, the document as of the last successful sync
  with this server and config. Nothing is sent when nothing changed. The changes go to
  `PATCH /api/1/configs/<id>/settings`, which applies them to the config as the server holds it now, so a change
  another machine made meanwhile to a different setting stays. The answer becomes the new base, and the other
  machines' changes in it are merged into the local config.
- **Download** (when a newer remote revision shows up, checked every minute). What the remote copy
  changed since the base is merged into the local config. Where both sides changed the same setting, the local
  value wins and is uploaded right after.
- **What a setting is.** Objects are compared key by key. Lists whose items all have a unique `id` (profiles,
  profile groups) are compared item by item, and an edited item is sent whole; a new item is added at the end of
  the remote list, and a reordering alone changes nothing. Any other list or value is sent whole. The vault is
  always sent whole: its salt, IV and ciphertext only work together.

The sync base is kept in `config.sync-base.yaml` in the config folder, with the server and config it belongs to,
so merges keep working across restarts. It holds the same settings as `config.yaml` (never the sync token) and is
written with the same permissions. Without a config folder (the browser build) it lasts for the session.

### Whole-document sync

Tabby falls back to uploading or downloading the whole document, as earlier versions did, when:

- There is no base yet: the first sync with a config, and every **Upload**/**Download** button in the config list,
  which pick the side that wins. A whole upload is conditional on the revision last seen
  (`X-Tabby-Expected-Revision`); when another machine wrote in between, the server refuses it (412) and Tabby
  downloads that machine's copy instead.
- The config is encrypted (Settings → Vault): the server can't change ciphertext, so it refuses per-setting changes
  with 409 `{"code": "encrypted"}`, and encrypted configs always sync whole.
- The server has no per-setting endpoint (404 or 405 from upstream's tabby-web or an older Tabby Web): Tabby
  remembers that for the server until it restarts.
- The stored document isn't a YAML mapping (409 `{"code": "unreadable"}`).

## WebDAV

**Sync with** → **WebDAV** takes the address of an existing folder, a user name and a password. Each `.yaml` or
`.yml` file in the folder is a config; **Upload as a new config** adds one. The address must be HTTPS, or plain HTTP
to this machine. Only Basic authentication works, so use an app password where the server offers them.

Everything above holds, with these differences:

- **Revisions.** A file's ETag is its revision. The minute's check asks with `If-None-Match`, a new file is written
  with `If-None-Match: *`, and any other write with the `If-Match` of the copy just read. A write refused with 412 is
  handled as Tabby Web's: a per-setting upload reads the file again and reapplies its changes (five tries), a whole
  upload merges with the sync base, or asks which copy to keep without one.
- **Per-setting sync** is done by Tabby itself: it reads the file, applies the changes and writes it back. An
  encrypted config syncs whole.
- **A file that isn't a config**, such as one cut short by a failed upload, is never merged or downloaded. An upload
  asks before replacing it.
- **Picking another server.** Changing the sync target, the address or the user name clears the picked config, so a
  file of the same name elsewhere doesn't replace the local config unasked.
- **The password** is kept in the system keychain, per address, user name and config folder. If the keychain fails it
  is kept in memory until Tabby closes, never in `config.yaml`. A user name and password typed into the address are
  moved to their own fields.

The file is as readable as `config.yaml`: the vault in it is encrypted, but host names and other settings are open to
whoever can read the folder, unless the config is encrypted (Settings → Vault).

### What the server must support

The server must send ETags, and strong ones: a file that only ever has a weak ETag can't be replaced safely, and Tabby
refuses to upload it. Apache's ETags are weak for the first second after a write, so Tabby waits that out.

Some servers ignore `If-Match` (rclone's `serve webdav`, for one). Tabby also compares the ETag itself right before
each write, so an earlier change is still noticed, but two machines writing within the same moment can overwrite each
other there. Apache's `mod_dav` honours it.

## The Tabby Web endpoint

`PATCH /api/1/configs/<id>/settings`, authenticated like the other config endpoints (sync token or session) and
only for the caller's own configs (404 otherwise):

```json
{
  "changes": [
    { "path": ["terminal", "fontSize"], "value": 14 },
    { "path": ["profiles", { "id": "ssh:a1b2" }], "value": { "id": "ssh:a1b2", "name": "Router" } },
    { "path": ["hotkeys", "copy"], "delete": true }
  ],
  "last_used_with_version": "1.0.300"
}
```

A path segment is an object key, or `{"id": "..."}` for the element of a list whose `id` field is that string.
The changes are applied in order: a set creates missing (or `null`) objects and lists on its way, and through an
`id` segment it replaces that element or appends it; a delete removes the key or element, and does nothing when
it isn't there. A path through a value of the wrong kind fails the request with 400 naming the change
(`{"changes": ["Change 1: path segment 1 is not inside an object"]}`) and nothing is saved. An empty list changes
nothing. The answer is the config as `GET /api/1/configs/<id>` returns it; a document that didn't change keeps its
revision (`modified_at`).

The server reads the stored content as YAML and writes it back as JSON, which every YAML reader reads, with every
string quoted. Concurrent requests are applied one over the other, never lost. The client and the server share the
apply rules' test vectors in `web/crates/core/tests/fixtures/setting-changes.json`.
