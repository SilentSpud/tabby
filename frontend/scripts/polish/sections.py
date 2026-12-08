"""Check sections for run.py; each takes a Ctx"""
import os
import time

ALL = ['keys']

APP = 'h.get(h.core.AppService)'
TERM = 'h.activeTerm()'


def wait_js(app, cond, timeout=10, interval=0.2):
    """Polls a JS expression until truthy; returns its last value"""
    end = time.time() + timeout
    value = None
    while time.time() < end:
        value = app.js(f'const v = ({cond}); return (v && typeof v === "object") ? true : v')
        if value:
            return value
        time.sleep(interval)
    return value


def tab_count(app):
    return app.js(f'return {APP}.tabs.length')


def pane_count(app):
    return app.js(f'const t = {APP}.activeTab; return t && t.getAllTabs ? t.getAllTabs().length : 0')


def type_line(ctx, text):
    ctx.display.type(text)
    ctx.display.key('Return')


def term_text(app):
    return app.js(f'return h.bufferText({TERM})')


def wait_text(app, text, timeout=10):
    return wait_js(app, f'h.bufferText({TERM}).includes({text!r})', timeout)


def keys(ctx):
    """Default hotkeys and typing through real X11 key events (WebKitGTK)"""
    ctx.write_config('enableWelcomeTab: false\nsidebarPlus:\n  enabled: false\n')
    app = ctx.start()
    d = ctx.display
    try:
        wait_js(app, f'{APP}.tabs.length > 0 && {TERM}?.frontend')
        app.focus()
        n0 = tab_count(app)
        d.key('ctrl+shift+t')
        ctx.check('keys: Ctrl-Shift-T opens a tab', wait_js(app, f'{APP}.tabs.length === {n0 + 1}'), tab_count(app))
        wait_js(app, f'{TERM}?.frontend && {TERM}.session?.open')
        time.sleep(1)
        type_line(ctx, 'echo typed-$((6*7))')
        ctx.check('keys: typing reaches the shell', wait_text(app, 'typed-42'))

        d.key('ctrl+shift+s')
        ctx.check('keys: Ctrl-Shift-S splits right', wait_js(app, f'{APP}.activeTab.getAllTabs?.().length === 2'), pane_count(app))
        d.key('ctrl+shift+d')
        ctx.check('keys: Ctrl-Shift-D splits down', wait_js(app, f'{APP}.activeTab.getAllTabs?.().length === 3'), pane_count(app))
        before = app.js(f'return {APP}.activeTab.getAllTabs().indexOf({TERM})')
        # Ctrl-Alt-arrows are workspace keys in openbox (and GNOME), so use Ctrl-Alt-[
        d.key('ctrl+alt+bracketleft')
        after = app.js(f'return {APP}.activeTab.getAllTabs().indexOf({TERM})')
        ctx.check('keys: Ctrl-Alt-[ moves pane focus', before != after, [before, after])
        ctx.shot('keys-split')

        idx = lambda: app.js(f'return {APP}.tabs.indexOf({APP}.activeTab)')  # noqa: E731
        i0 = idx()
        d.key('ctrl+Tab')
        i1 = idx()
        ctx.check('keys: Ctrl-Tab next tab', i1 == (i0 + 1) % tab_count(app), [i0, i1])
        d.key('ctrl+shift+Tab')
        ctx.check('keys: Ctrl-Shift-Tab previous tab', idx() == i0, [i1, idx()])
        d.key('alt+1')
        ctx.check('keys: Alt-1 selects tab 1', idx() == 0, idx())
        d.key('ctrl+shift+Right')
        ctx.check('keys: Ctrl-Shift-Right next tab', idx() == 1, idx())
        d.key('ctrl+shift+Left')
        ctx.check('keys: Ctrl-Shift-Left previous tab', idx() == 0, idx())

        # zoom
        z0 = app.js(f'return {TERM}.zoom')
        d.key('ctrl+equal')
        z1 = app.js(f'return {TERM}.zoom')
        d.key('ctrl+minus')
        d.key('ctrl+minus')
        z2 = app.js(f'return {TERM}.zoom')
        d.key('ctrl+0')
        z3 = app.js(f'return {TERM}.zoom')
        ctx.check('keys: Ctrl-= / Ctrl-- / Ctrl-0 zoom the terminal', (z1, z2, z3) == (z0 + 1, z0 - 1, 0), [z0, z1, z2, z3])

        # clipboard: copy a selection, paste it back
        type_line(ctx, 'clear; echo clip-$((40+2))')
        wait_text(app, 'clip-42')
        app.js(f'''const t = {TERM}; const pos = h.findInViewport(t, 'clip-42');
            t.frontend.xterm.select(pos.col, t.frontend.xterm.buffer.active.viewportY + pos.row, 7); return 1''')
        d.key('ctrl+shift+c')
        clip = app.js('return await h.get(h.core.PlatformService).readClipboard()')
        ctx.check('keys: Ctrl-Shift-C copies the selection', clip == 'clip-42', clip)
        app.js("h.get(h.core.PlatformService).setClipboard({ text: 'echo pasted-$((1+1))' }); return 1")
        time.sleep(0.3)
        d.key('ctrl+shift+v')
        d.key('Return')
        ctx.check('keys: Ctrl-Shift-V pastes', wait_text(app, 'pasted-2'))

        d.key('ctrl+shift+f')
        ctx.check('keys: Ctrl-Shift-F opens search', wait_js(app, f'{TERM}.showSearchPanel', 3))
        ctx.shot('keys-search')
        d.key('Escape')

        d.key('ctrl+shift+p')
        ctx.check('keys: Ctrl-Shift-P opens the command selector', wait_js(app, "document.querySelector('.modal .selector, .modal input')", 3))
        ctx.shot('keys-command-selector')
        d.key('Escape')
        wait_js(app, "!document.querySelector('.modal')", 3)

        d.key('ctrl+shift+r')
        ctx.check('keys: Ctrl-Shift-R opens rename', wait_js(app, "document.querySelector('.modal input')", 3))
        d.key('Escape')
        wait_js(app, "!document.querySelector('.modal')", 3)

        d.key('ctrl+c')
        type_line(ctx, 'sleep 30')
        time.sleep(0.5)
        d.key('ctrl+c')
        type_line(ctx, 'echo after-ctrl-c')
        ctx.check('keys: Ctrl-C interrupts', wait_text(app, 'after-ctrl-c', 5))

        n = tab_count(app)
        d.key('ctrl+shift+w')
        ctx.check('keys: Ctrl-Shift-W closes', wait_js(app, f'{APP}.tabs.length === {n - 1}', 5), tab_count(app))
        # keycode 95 = F11; `xdotool key F11` adds Alt under Xvfb's keymap
        d.key('95')
        ctx.check('keys: F11 toggles fullscreen', wait_js(app, 'h.get(h.core.HostWindowService).isFullscreen', 3))
        ctx.shot('keys-fullscreen')
        d.key('95')
        ctx.check('keys: F11 leaves fullscreen', wait_js(app, '!h.get(h.core.HostWindowService).isFullscreen', 3))
    finally:
        app.quit()
