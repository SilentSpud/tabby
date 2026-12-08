## Default Permission

Everything the russh shim in tabby-tauri needs: SSH connections, channels, forwards, agent and SFTP.

#### This default permission set includes the following:

- `allow-ssh-supported-algorithms`
- `allow-ssh-is-pageant-running`
- `allow-ssh-key-parse`
- `allow-ssh-key-free`
- `allow-ssh-public-key-parse`
- `allow-ssh-connect`
- `allow-ssh-reply`
- `allow-ssh-disconnect`
- `allow-ssh-auth-none`
- `allow-ssh-auth-password`
- `allow-ssh-auth-publickey`
- `allow-ssh-auth-agent`
- `allow-ssh-auth-keyboard-interactive-start`
- `allow-ssh-auth-keyboard-interactive-respond`
- `allow-ssh-open-session-channel`
- `allow-ssh-open-direct-tcpip`
- `allow-ssh-tcpip-forward`
- `allow-ssh-cancel-tcpip-forward`
- `allow-ssh-channel-activate`
- `allow-ssh-channel-drop`
- `allow-ssh-channel-bridge`
- `allow-ssh-channel-request-pty`
- `allow-ssh-channel-request-shell`
- `allow-ssh-channel-request-exec`
- `allow-ssh-channel-request-subsystem`
- `allow-ssh-channel-request-env`
- `allow-ssh-channel-request-x11`
- `allow-ssh-channel-request-agent-forwarding`
- `allow-ssh-channel-window-change`
- `allow-ssh-channel-signal`
- `allow-ssh-stream-write`
- `allow-ssh-stream-ack`
- `allow-ssh-stream-eof`
- `allow-ssh-stream-resize`
- `allow-ssh-stream-close`
- `allow-ssh-forward-start`
- `allow-ssh-forward-stop`
- `allow-ssh-agent-connect`
- `allow-sftp-start`
- `allow-sftp-close`
- `allow-sftp-read-dir`
- `allow-sftp-stat`
- `allow-sftp-lstat`
- `allow-sftp-mkdir`
- `allow-sftp-rmdir`
- `allow-sftp-unlink`
- `allow-sftp-rename`
- `allow-sftp-chmod`
- `allow-sftp-readlink`
- `allow-sftp-symlink`
- `allow-sftp-realpath`
- `allow-sftp-open`
- `allow-sftp-file-read`
- `allow-sftp-file-write`
- `allow-sftp-file-flush`
- `allow-sftp-file-close`

## Permission Table

<table>
<tr>
<th>Identifier</th>
<th>Description</th>
</tr>


<tr>
<td>

`tabby-ssh:allow-sftp-chmod`

</td>
<td>

Enables the sftp_chmod command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-chmod`

</td>
<td>

Denies the sftp_chmod command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-close`

</td>
<td>

Enables the sftp_close command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-close`

</td>
<td>

Denies the sftp_close command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-file-close`

</td>
<td>

Enables the sftp_file_close command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-file-close`

</td>
<td>

Denies the sftp_file_close command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-file-flush`

</td>
<td>

Enables the sftp_file_flush command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-file-flush`

</td>
<td>

Denies the sftp_file_flush command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-file-read`

</td>
<td>

Enables the sftp_file_read command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-file-read`

</td>
<td>

Denies the sftp_file_read command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-file-write`

</td>
<td>

Enables the sftp_file_write command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-file-write`

</td>
<td>

Denies the sftp_file_write command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-lstat`

</td>
<td>

Enables the sftp_lstat command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-lstat`

</td>
<td>

Denies the sftp_lstat command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-mkdir`

</td>
<td>

Enables the sftp_mkdir command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-mkdir`

</td>
<td>

Denies the sftp_mkdir command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-open`

</td>
<td>

Enables the sftp_open command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-open`

</td>
<td>

Denies the sftp_open command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-read-dir`

</td>
<td>

Enables the sftp_read_dir command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-read-dir`

</td>
<td>

Denies the sftp_read_dir command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-readlink`

</td>
<td>

Enables the sftp_readlink command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-readlink`

</td>
<td>

Denies the sftp_readlink command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-realpath`

</td>
<td>

Enables the sftp_realpath command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-realpath`

</td>
<td>

Denies the sftp_realpath command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-rename`

</td>
<td>

Enables the sftp_rename command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-rename`

</td>
<td>

Denies the sftp_rename command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-rmdir`

</td>
<td>

Enables the sftp_rmdir command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-rmdir`

</td>
<td>

Denies the sftp_rmdir command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-start`

</td>
<td>

Enables the sftp_start command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-start`

</td>
<td>

Denies the sftp_start command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-stat`

</td>
<td>

Enables the sftp_stat command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-stat`

</td>
<td>

Denies the sftp_stat command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-symlink`

</td>
<td>

Enables the sftp_symlink command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-symlink`

</td>
<td>

Denies the sftp_symlink command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-sftp-unlink`

</td>
<td>

Enables the sftp_unlink command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-sftp-unlink`

</td>
<td>

Denies the sftp_unlink command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-agent-connect`

</td>
<td>

Enables the ssh_agent_connect command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-agent-connect`

</td>
<td>

Denies the ssh_agent_connect command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-auth-agent`

</td>
<td>

Enables the ssh_auth_agent command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-auth-agent`

</td>
<td>

Denies the ssh_auth_agent command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-auth-keyboard-interactive-respond`

</td>
<td>

Enables the ssh_auth_keyboard_interactive_respond command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-auth-keyboard-interactive-respond`

</td>
<td>

Denies the ssh_auth_keyboard_interactive_respond command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-auth-keyboard-interactive-start`

</td>
<td>

Enables the ssh_auth_keyboard_interactive_start command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-auth-keyboard-interactive-start`

</td>
<td>

Denies the ssh_auth_keyboard_interactive_start command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-auth-none`

</td>
<td>

Enables the ssh_auth_none command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-auth-none`

</td>
<td>

Denies the ssh_auth_none command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-auth-password`

</td>
<td>

Enables the ssh_auth_password command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-auth-password`

</td>
<td>

Denies the ssh_auth_password command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-auth-publickey`

</td>
<td>

Enables the ssh_auth_publickey command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-auth-publickey`

</td>
<td>

Denies the ssh_auth_publickey command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-cancel-tcpip-forward`

</td>
<td>

Enables the ssh_cancel_tcpip_forward command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-cancel-tcpip-forward`

</td>
<td>

Denies the ssh_cancel_tcpip_forward command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-activate`

</td>
<td>

Enables the ssh_channel_activate command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-activate`

</td>
<td>

Denies the ssh_channel_activate command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-bridge`

</td>
<td>

Enables the ssh_channel_bridge command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-bridge`

</td>
<td>

Denies the ssh_channel_bridge command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-drop`

</td>
<td>

Enables the ssh_channel_drop command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-drop`

</td>
<td>

Denies the ssh_channel_drop command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-request-agent-forwarding`

</td>
<td>

Enables the ssh_channel_request_agent_forwarding command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-request-agent-forwarding`

</td>
<td>

Denies the ssh_channel_request_agent_forwarding command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-request-env`

</td>
<td>

Enables the ssh_channel_request_env command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-request-env`

</td>
<td>

Denies the ssh_channel_request_env command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-request-exec`

</td>
<td>

Enables the ssh_channel_request_exec command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-request-exec`

</td>
<td>

Denies the ssh_channel_request_exec command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-request-pty`

</td>
<td>

Enables the ssh_channel_request_pty command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-request-pty`

</td>
<td>

Denies the ssh_channel_request_pty command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-request-shell`

</td>
<td>

Enables the ssh_channel_request_shell command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-request-shell`

</td>
<td>

Denies the ssh_channel_request_shell command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-request-subsystem`

</td>
<td>

Enables the ssh_channel_request_subsystem command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-request-subsystem`

</td>
<td>

Denies the ssh_channel_request_subsystem command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-request-x11`

</td>
<td>

Enables the ssh_channel_request_x11 command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-request-x11`

</td>
<td>

Denies the ssh_channel_request_x11 command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-signal`

</td>
<td>

Enables the ssh_channel_signal command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-signal`

</td>
<td>

Denies the ssh_channel_signal command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-channel-window-change`

</td>
<td>

Enables the ssh_channel_window_change command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-channel-window-change`

</td>
<td>

Denies the ssh_channel_window_change command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-connect`

</td>
<td>

Enables the ssh_connect command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-connect`

</td>
<td>

Denies the ssh_connect command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-disconnect`

</td>
<td>

Enables the ssh_disconnect command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-disconnect`

</td>
<td>

Denies the ssh_disconnect command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-forward-start`

</td>
<td>

Enables the ssh_forward_start command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-forward-start`

</td>
<td>

Denies the ssh_forward_start command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-forward-stop`

</td>
<td>

Enables the ssh_forward_stop command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-forward-stop`

</td>
<td>

Denies the ssh_forward_stop command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-is-pageant-running`

</td>
<td>

Enables the ssh_is_pageant_running command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-is-pageant-running`

</td>
<td>

Denies the ssh_is_pageant_running command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-key-free`

</td>
<td>

Enables the ssh_key_free command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-key-free`

</td>
<td>

Denies the ssh_key_free command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-key-parse`

</td>
<td>

Enables the ssh_key_parse command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-key-parse`

</td>
<td>

Denies the ssh_key_parse command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-open-direct-tcpip`

</td>
<td>

Enables the ssh_open_direct_tcpip command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-open-direct-tcpip`

</td>
<td>

Denies the ssh_open_direct_tcpip command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-open-session-channel`

</td>
<td>

Enables the ssh_open_session_channel command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-open-session-channel`

</td>
<td>

Denies the ssh_open_session_channel command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-public-key-parse`

</td>
<td>

Enables the ssh_public_key_parse command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-public-key-parse`

</td>
<td>

Denies the ssh_public_key_parse command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-reply`

</td>
<td>

Enables the ssh_reply command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-reply`

</td>
<td>

Denies the ssh_reply command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-stream-ack`

</td>
<td>

Enables the ssh_stream_ack command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-stream-ack`

</td>
<td>

Denies the ssh_stream_ack command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-stream-close`

</td>
<td>

Enables the ssh_stream_close command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-stream-close`

</td>
<td>

Denies the ssh_stream_close command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-stream-eof`

</td>
<td>

Enables the ssh_stream_eof command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-stream-eof`

</td>
<td>

Denies the ssh_stream_eof command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-stream-resize`

</td>
<td>

Enables the ssh_stream_resize command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-stream-resize`

</td>
<td>

Denies the ssh_stream_resize command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-stream-write`

</td>
<td>

Enables the ssh_stream_write command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-stream-write`

</td>
<td>

Denies the ssh_stream_write command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-supported-algorithms`

</td>
<td>

Enables the ssh_supported_algorithms command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-supported-algorithms`

</td>
<td>

Denies the ssh_supported_algorithms command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:allow-ssh-tcpip-forward`

</td>
<td>

Enables the ssh_tcpip_forward command without any pre-configured scope.

</td>
</tr>

<tr>
<td>

`tabby-ssh:deny-ssh-tcpip-forward`

</td>
<td>

Denies the ssh_tcpip_forward command without any pre-configured scope.

</td>
</tr>
</table>
