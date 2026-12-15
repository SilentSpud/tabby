# Automatic secondary verification

Tabby can answer a second-factor prompt (a one-time code, a bastion's Duo passcode, a second login
inside the session) with a secret from the vault. Each answer comes from a rule, set up in
Settings > Secondary verification.

## Rules

Rules live in the config under `secondaryVerification.rules`, so config sync carries them. They hold
only references to vault entries (the entry's type and key), never a secret; on another machine a
rule answers only if the vault syncs too.

| Field | Meaning |
| --- | --- |
| `name` | Shown in the notice after the rule answers |
| `enabled` | Off: the rule never fires |
| `prompt`, `regex`, `caseSensitive` | Text the prompt contains, or a regular expression. Case-insensitive by default |
| `windowSeconds` | How long after the session starts (or the SSH login begins) the rule may fire |
| `channels` | `keyboard-interactive` (SSH login prompts) and/or `terminal` (prompts printed in the terminal) |
| `profiles`, `types` | Profile IDs and connection types (`ssh`, `local`, `telnet`, `serial`); empty for any |
| `host`, `port`, `user` | Globs (`*`, `?`) and a port; empty for any. A rule naming a host or user never matches a connection without one. A serial profile's device counts as its host |
| `answer` | `{ kind: 'vault', type, key }` for a vault entry, or `{ kind: 'connection-otp' }` for the SSH connection's own authenticator secret |

The first enabled rule that matches answers. An authenticator secret (`totp`, or `ssh:otp`) answers
with its current code; anything else is typed as it is. Settings can create two generic vault entry
types for rules: `totp` (an `otpauth://totp/` URI) and `secret`, both keyed `{ id, description }`.

## Safety

- A rule fires at most once per session (terminal) or login (SSH keyboard-interactive), so a
  rejected answer is never retried in a loop. In the terminal the rule is used up as soon as it
  matches, even if the vault unlock is cancelled.
- It fires only within its time window, on a prompt that matches, for a connection that matches.
- In the terminal, only the line the cursor is on counts: the text after the last CR or LF, outside
  the alternate screen (full-screen programs), and confirmed against the line xterm.js shows. The
  output must then stay quiet for 300 ms, and any typing or output in between cancels the answer.
  A `cat` of a file containing the prompt is followed by more output and is never answered.
- A locked vault is unlocked first (its usual dialog); with the vault off nothing is answered.
- A notice names the rule that answered, never the answer. Nothing about answers is logged.
- At an SSH login round that can't be answered whole, only answers that don't show in clear are
  prefilled in the panel: one-time codes, and prompts that don't echo.

A prompt is text the remote side prints, so a rule hands its secret to anything that prints a
matching prompt on a matching connection within the window. So a rule answering from the vault
answers nothing until it picks profiles or names a host (wildcards alone don't count), and new
rules only answer SSH login prompts until the terminal is ticked. Keep terminal rules narrow: name
the host and keep the window short.

## Authenticator secrets saved before rules

The per-profile "One-time codes" secret (`ssh:otp`, keyed by user, host and port) still works: the
default config has a built-in rule (`ssh-authenticator`) that answers SSH keyboard-interactive prompts
matching the old one-time code pattern with the connection's own secret, within 300 seconds of the
login starting. No stored secret is moved or rewritten. The rule can be edited or disabled like any
other; Settings can restore it after it's deleted. The SSH profile editor still stores the secret,
and lists the rules that apply to the profile.
