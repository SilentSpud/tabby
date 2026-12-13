/**
 * Control-mode transcripts recorded from tmux 3.6 under script(1), hence the `\r\n` line ends.
 * Hostnames, users and ids in shell-integration OSCs replaced.
 * @hidden
 */

/** `tmux -CC new-session`, then: list-windows, send-keys, two splits, new-window, rename, resize, capture-pane, display, a bad command, kill-pane, kill-window, detach */
export const NEW_SESSION_TRANSCRIPT = [
    '\x1bP1000p%begin 1797139977 272 0',
    '%end 1797139977 272 0',
    '%window-add @0',
    '%sessions-changed',
    '%session-changed $0 rec',
    '%begin 1797139978 278 1',
    '$0 @0 1 b25d,80x24,0,0,0 bash',
    '%end 1797139978 278 1',
    '%begin 1797139978 279 1',
    '%end 1797139978 279 1',
    '%output %0 echo hi\\015\\012',
    '%begin 1797139979 280 1',
    '%end 1797139979 280 1',
    '%window-pane-changed @0 %1',
    '%layout-change @0 8205,80x24,0,0{40x24,0,0,0,39x24,41,0,1} 8205,80x24,0,0{40x24,0,0,0,39x24,41,0,1} *',
    '%window-renamed @0 tmux',
    '%begin 1797139979 284 1',
    '%end 1797139979 284 1',
    '%window-pane-changed @0 %2',
    '%layout-change @0 d67e,80x24,0,0{40x24,0,0,0,39x24,41,0[39x12,41,0,1,39x11,41,13,2]} d67e,80x24,0,0{40x24,0,0,0,39x24,41,0[39x12,41,0,1,39x11,41,13,2]} *',
    '%window-renamed @0 bash',
    '%begin 1797139980 288 1',
    '%end 1797139980 288 1',
    '%session-window-changed $0 @1',
    '%window-add @1',
    '%begin 1797139980 291 1',
    '%end 1797139980 291 1',
    '%window-renamed @1 renamed',
    '%begin 1797139981 293 1',
    '%end 1797139981 293 1',
    '%layout-change @0 77dd,100x30,0,0{50x30,0,0,0,49x30,51,0[49x15,51,0,1,49x14,51,16,2]} 77dd,100x30,0,0{50x30,0,0,0,49x30,51,0[49x15,51,0,1,49x14,51,16,2]} -',
    '%layout-change @1 b260,80x24,0,0,3 b260,80x24,0,0,3 *',
    '%begin 1797139981 298 1',
    'echo hi',
    '',
    '',
    '%end 1797139981 298 1',
    '%begin 1797139981 299 1',
    '0 1 0 50x30',
    '%end 1797139981 299 1',
    '%begin 1797139982 300 1',
    'parse error: unknown command: bogus-command',
    '%error 1797139982 300 1',
    '%begin 1797139982 301 1',
    '%end 1797139982 301 1',
    '%layout-change @0 6b8b,100x30,0,0{50x30,0,0,0,49x30,51,0,1} 6b8b,100x30,0,0{50x30,0,0,0,49x30,51,0,1} -',
    '%window-pane-changed @0 %1',
    '%begin 1797139983 304 1',
    '%end 1797139983 304 1',
    '%session-window-changed $0 @0',
    '%unlinked-window-close @1',
    '%exit',
    '\x1b\\',
].join('\r\n')

/** `tmux -CC attach` to a session with two windows, UTF-8 output, `pause-after` (so `%extended-output`), then `kill-server` */
export const ATTACH_TRANSCRIPT = [
    '\x1bP1000p%begin 1797140038 287 0',
    '%end 1797140038 287 0',
    '%session-changed $0 work',
    '%begin 1797140039 292 1',
    '%end 1797140039 292 1',
    '%output %0 printf \'\\134e[31m\xc3\xa9\xe2\x82\xac\\134\\134\\134n\'\\015\\012',
    '%begin 1797140040 293 1',
    '%end 1797140040 293 1',
    '%begin 1797140040 294 1',
    '%end 1797140040 294 1',
    '%extended-output %1 0 : echo x\\015\\012',
    '%extended-output %0 0 : \\033[1;33mWARNING\\033[0m\\015\\012',
    '%extended-output %2 0 : \\033]3008;start=00000000-0000-0000-0000-000000000000;type=shell;user=user;hostname=host\\033\\134',
    '%begin 1797140041 295 1',
    '%end 1797140041 295 1',
    '%sessions-changed',
    '%exit',
    '\x1b\\',
].join('\r\n')

/** Encodes a transcript string as the bytes tmux sent: each char is one byte */
export function transcriptBytes (transcript: string): Uint8Array {
    return Uint8Array.from(transcript, c => c.charCodeAt(0))
}
