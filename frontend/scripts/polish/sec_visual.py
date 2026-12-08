"""Screenshots of the main screens for the visual parity review (docs/migration/screenshots/w3-polish).
Pass `--shots DIR`; images are of the app window only. Checks are layout sanity checks."""
import json
import os
import time

from sec_app import open_settings_page
from sections import APP, TERM, wait_js


def wshot(ctx, app, name):
    if ctx.shots:
        time.sleep(0.6)
        ctx.display.shot(os.path.join(ctx.shots, f'{name}.png'), window=app.wid or 'root')


OVERFLOW = """return [...document.querySelectorAll('.tab-bar button, .tab-bar .btn, .titlebar-buttons, .window-controls, .btn-tab-bar')]
    .filter(e => e.getClientRects().length).filter(e => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1 })
    .map(e => e.className.toString().slice(0, 40))"""


def visual(ctx):
    """Terminal, split, SSH, settings pages, hotkeys, command palette, sidebar; narrow window"""
    port = ctx.fx.sshd()
    user = os.environ.get('USER') or 'root'
    ssh = {'type': 'ssh', 'name': 'Visual SSH', 'id': 'ssh:visual', 'options': {
        'host': '127.0.0.1', 'port': port, 'user': user, 'auth': 'publicKey', 'privateKeys': [f'file://{ctx.work}/id'], 'reuseSession': False}}
    ctx.write_config('enableWelcomeTab: false\nssh:\n  verifyHostKeys: false\nsidebarPlus:\n  enabled: false\n'
                     f'profiles:\n  - {json.dumps(ssh)}\n')
    app = ctx.start()
    d = ctx.display
    try:
        wait_js(app, f'{TERM}?.session?.open', 15)
        app.focus()
        if app.wid:
            d.xdo('windowsize', app.wid, 1000, 640, check=False)
            time.sleep(1)
        d.type('ls /\n')
        time.sleep(0.8)
        wshot(ctx, app, 'terminal')
        d.key('ctrl+shift+d')
        wait_js(app, f'{APP}.activeTab.getAllTabs?.().length === 2', 5)
        time.sleep(0.8)
        wshot(ctx, app, 'split')
        app.js(f'await h.get(h.core.ProfilesService).openNewTabForProfile({json.dumps(ssh)}); return 1')
        wait_js(app, f"{TERM}?.session?.open && {TERM}.profile?.type === 'ssh'", 20)
        time.sleep(1)
        wshot(ctx, app, 'ssh')
        for page, name in (('Application', 'settings-application'), ('Appearance', 'settings-appearance'),
                           ('Profiles & connections', 'settings-profiles'), ('Hotkeys', 'settings-hotkeys'),
                           ('Color scheme', 'settings-colors'), ('Plugins', 'settings-plugins')):
            open_settings_page(ctx, app, page)
            time.sleep(0.8)
            wshot(ctx, app, name)
            if name == 'settings-hotkeys':
                chips = app.js("""return [...document.querySelectorAll('.settings-tab .hotkey, .settings-tab multi-hotkey-input, .settings-tab .multi-hotkey-input')]
                    .filter(e => e.getClientRects().length).filter(e => { const r = e.getBoundingClientRect(); const p = e.closest('td, .content-box, .tab-pane')?.getBoundingClientRect();
                    return p && r.right > p.right + 1 }).length""")
                ctx.check('visual: hotkey chips stay inside their column', chips == 0, chips)
        d.key('Escape')
        app.focus()
        d.key('ctrl+shift+p')
        time.sleep(0.8)
        wshot(ctx, app, 'command-palette')
        d.key('Escape')
        if app.wid:
            d.xdo('windowsize', app.wid, 560, 480, check=False)
            time.sleep(1)
        out = app.js(OVERFLOW)
        ctx.check('visual: tab bar and window buttons fit a 560px window', out == [], out)
        wshot(ctx, app, 'narrow-window')
    finally:
        app.quit()

    ctx.write_config('enableWelcomeTab: false\nssh:\n  verifyHostKeys: false\nsidebarPlus:\n  enabled: true\n'
                     f'profiles:\n  - {json.dumps(ssh)}\n')
    app = ctx.start(log_name='app2.log')
    try:
        wait_js(app, "document.querySelector('.sidebar-plus-tree-host')", 15)
        app.focus()
        if app.wid:
            d.xdo('windowsize', app.wid, 1000, 640, check=False)
            time.sleep(1)
        wshot(ctx, app, 'sidebar')
        if app.wid:
            d.xdo('windowsize', app.wid, 640, 480, check=False)
            time.sleep(1)
        out = app.js(OVERFLOW)
        ctx.check('visual: with the sidebar, the window buttons fit a 640px window', out == [], out)
        wshot(ctx, app, 'sidebar-narrow')
    finally:
        app.quit()
