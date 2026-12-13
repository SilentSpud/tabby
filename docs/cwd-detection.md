# Working directory detection

Tabby follows the remote shell's current directory (for SFTP, "copy path" and new tabs in the same folder) when
the shell reports it with the `OSC 1337;CurrentDir=<path>` escape sequence after each prompt. Add one of these to
the shell's startup file on the remote host.

Shells that already send `OSC 7;file://<host>/<path>` (fish, and the VTE integration many distributions enable for
bash and zsh) or ConEmu's `OSC 9;9;<path>` work as they are. A local tab ignores an `OSC 7` that names another host,
so a remote shell run inside it can't change its folder.

**bash** (`~/.bashrc`):

```bash
export PS1="$PS1\[\e]1337;CurrentDir="'$(pwd)\a\]'
```

**zsh** (`~/.zshrc`):

```zsh
precmd () { echo -n "\x1b]1337;CurrentDir=$(pwd)\x07" }
```

**fish** (`~/.config/fish/config.fish`):

```fish
function __tabby_working_directory_reporting --on-event fish_prompt
    echo -en "\e]1337;CurrentDir=$PWD\x7"
end
```

Reconnect after editing the file. Inside tmux or screen the sequence has to be passed through to the outer
terminal, which neither does by default.
