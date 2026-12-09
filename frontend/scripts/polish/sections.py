"""Check sections for run.py; each takes a Ctx"""
import os
import time

ALL = ['keys', 'cli', 'close', 'ssh', 'terminal', 'toolbar', 'recovery', 'vault', 'plugins', 'network', 'sidebar']


def find(name):
    """A section by name, from this module or a `sec_*` module"""
    import importlib
    if name in globals():
        return globals()[name]
    for mod in ('sec_ssh', 'sec_terminal', 'sec_app', 'sec_sidebar', 'sec_visual'):
        try:
            m = importlib.import_module(mod)
        except ModuleNotFoundError:
            continue
        if hasattr(m, name):
            return getattr(m, name)
    raise KeyError(name)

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


def tab_summary(app):
    return app.js(f"""return {APP}.tabs.map(t => {{
        const leaf = t.getFocusedTab ? (t.getFocusedTab() ?? t.getAllTabs()[0]) : t
        return {{ title: t.title, cwd: leaf?.profile?.options?.cwd ?? null, command: leaf?.profile?.options?.command ?? null,
                  args: leaf?.profile?.options?.args ?? null }}
    }})""")


def window_state(app):
    return app.js("""const w = h.get(h.core.HostWindowService).window;
        return { visible: await w.isVisible(), minimized: await w.isMinimized(), focused: await w.isFocused() }""")


def cli(ctx):
    """`tabby open DIR` at startup, then second-instance `run`, `paste`, `profile`, `quickConnect`, `recent`, `open`"""
    ssh_port = ctx.fx.sshd()
    ctx.write_config(f"""enableWelcomeTab: false
sidebarPlus:
  enabled: false
profiles:
  - type: local
    name: Probe Profile
    id: local:custom:probe
    options:
      command: /bin/sh
      args: ['-c', 'echo probe-profile-$((40+2)); exec /bin/sh']
ssh:
  verifyHostKeys: false
""")
    os.makedirs(f'{ctx.work}/dir with space', exist_ok=True)
    app = ctx.start(args=['open', f'{ctx.work}/dir with space'])
    d = ctx.display
    try:
        wait_js(app, f'{APP}.tabs.length > 0')
        tabs = tab_summary(app)
        ctx.check('cli: startup `open DIR` opens one tab in DIR', len(tabs) == 1 and tabs[0]['cwd'] == f'{ctx.work}/dir with space', tabs)
        wait_js(app, f'{TERM}?.session?.open')
        time.sleep(0.5)
        app.focus()
        type_line(ctx, 'pwd')
        ctx.check('cli: the shell runs in DIR', wait_text(app, 'dir with space'))

        # A second instance raises a minimized window (Electron's `window-bring-to-front`)
        app.js("""const { tauriIPC } = await h.tauri(); h.state.cmds = []; if (!h.state.cmdSpy) { h.state.cmdSpy = true;
            const orig = tauriIPC.invoke; tauriIPC.invoke = (c, a, o) => { h.state.cmds.push(c); return orig(c, a, o) } }; return 1""")
        d.xdo('windowminimize', '--sync', app.wid, check=False)
        time.sleep(0.5)
        before = window_state(app)
        r = app.second_instance(['open', '/tmp'])
        ctx.check('cli: second instance exits 0', r.returncode == 0, r.stderr[-300:])
        time.sleep(1)
        after = window_state(app)
        ctx.check('cli: a second instance un-minimizes and focuses the window',
                  before['minimized'] and not after['minimized'] and after['visible'] and after['focused'], [before, after])
        cmds = app.js("return h.state.cmds.filter(c => c.startsWith('window_'))")
        ctx.check('cli: the CLI handler raises the window through `window_bring_to_front`', 'window_bring_to_front' in cmds, cmds)

        # `bringToFront()` on its own: from minimized and from hidden (the quake window when docked)
        for how in ('minimize', 'hide'):
            if how == 'minimize':
                d.xdo('windowminimize', '--sync', app.wid, check=False)
            else:
                app.js('await h.get(h.core.HostWindowService).window.hide(); return 1')
            time.sleep(0.5)
            before = window_state(app)
            app.js('h.get(h.core.HostWindowService).bringToFront(); return 1')
            time.sleep(1)
            after = window_state(app)
            gone = before['minimized'] if how == 'minimize' else not before['visible']
            ctx.check(f"cli: bringToFront() restores a {'minimized' if how == 'minimize' else 'hidden'} window and focuses it",
                      gone and after['visible'] and not after['minimized'] and after['focused'], [before, after])
        ctx.check('cli: second-instance `open /tmp` opens a tab', wait_js(app, f'{APP}.tabs.length === 2', 10)
                  and tab_summary(app)[-1]['cwd'] == '/tmp', tab_summary(app))

        # `run` asks first (native message box); Enter accepts the default "Run"
        import subprocess
        proc = subprocess.Popen(['bash', '-c', 'cd /var && exec "$0" run -- /bin/sh -c "echo run-$((40+2)); exec sh"', app.proc.args[0]],
                                env={k: v for k, v in app.env.items() if k != 'TABBY_POLISH_PROBE'})
        proc.wait(20)
        time.sleep(1.5)
        ctx.shot('cli-run-confirm')
        d.key('Return')
        ok = wait_js(app, f'{APP}.tabs.length === 3', 10)
        ctx.check('cli: second-instance `run` opens a tab after the confirmation', ok, tab_summary(app))
        if ok:
            ctx.check('cli: `run` executes the command', wait_text(app, 'run-42'), term_text(app)[-200:])

        app.focus()
        n = tab_count(app)
        proc = subprocess.Popen([app.proc.args[0], 'paste', 'echo pasted-by-cli'], env={k: v for k, v in app.env.items() if k != 'TABBY_POLISH_PROBE'})
        proc.wait(20)
        time.sleep(1.5)
        ctx.shot('cli-paste-confirm')
        d.key('Return')
        time.sleep(0.5)
        d.key('Return')
        ctx.check('cli: `paste TEXT` types into the active terminal', wait_text(app, 'pasted-by-cli'), term_text(app)[-200:])
        ctx.check('cli: `paste` opens no tab/window', tab_count(app) == n, tab_count(app))

        r = app.second_instance(['profile', 'Probe Profile'])
        ok = wait_js(app, f'{APP}.tabs.length === {n + 1}', 10)
        ctx.check('cli: `profile NAME` opens the profile', ok and wait_text(app, 'probe-profile-42'), tab_summary(app)[-1:])

        user = os.environ.get('USER') or 'root'
        r = app.second_instance(['quickConnect', 'ssh', f'{user}@127.0.0.1:{ssh_port}'])
        ok = wait_js(app, f'{APP}.tabs.length === {n + 2}', 10)
        tag = app.js(f'return {TERM}?.constructor.hostTag ?? null')
        ctx.check('cli: `quickConnect ssh user@host:port` opens an SSH tab', ok and tag == 'ssh-tab', tag)

        r = app.second_instance(['tabby://profile?profileName=Probe%20Profile'][0:1])
        ctx.check('cli: tabby:// profile URL opens the profile', wait_js(app, f'{APP}.tabs.length === {n + 3}', 10), tab_count(app))

        # Only launches from the profile selector are recorded as recent (as before)
        app.js("const p = h.get(h.core.ProfilesService); await p.launchProfile((await p.getProfiles()).find(x => x.name === 'Probe Profile')); return 1")
        time.sleep(1)
        n = tab_count(app)
        r = app.second_instance(['recent', '0'])
        ctx.check('cli: `recent 0` opens the most recent profile', wait_js(app, f'{APP}.tabs.length === {n + 1}', 10)
                  and tab_summary(app)[-1]['title'] == 'Probe Profile', [n, tab_summary(app)[-1:]])
        ctx.shot('cli-tabs')
        windows = d.xdo('search', '--onlyvisible', '--pid', app.proc.pid, check=False).split()
        ctx.check('cli: no extra windows were opened', len(windows) == 1, windows)
    finally:
        app.quit()
