"""Sidebar checks: profile tree, opening an SSH profile"""
import json
import os
import time

from sections import TERM, wait_js


def row_center(app, selector_js):
    return app.js(f"""const e = {selector_js}; if (!e) return null; const r = e.getBoundingClientRect();
        return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]""")


def double_click(ctx, app, xy):
    ctx.display.xdo('mousemove', *app.client_to_screen(*xy))
    time.sleep(0.1)
    ctx.display.xdo('click', '--repeat', '2', '--delay', '80', '1')


def sidebar(ctx):
    """Sidebar: profile tree, opening an SSH profile"""
    port = ctx.fx.sshd()
    user = os.environ.get('USER') or 'root'
    key = f'{ctx.work}/id'
    profile = {'type': 'ssh', 'name': 'Sidebar SSH', 'id': 'ssh:sidebar-probe', 'options': {
        'host': '127.0.0.1', 'port': port, 'user': user, 'auth': 'publicKey', 'privateKeys': [f'file://{key}'], 'reuseSession': False}}
    ctx.write_config('enableWelcomeTab: false\nssh:\n  verifyHostKeys: false\nsidebarPlus:\n  enabled: true\n'
                     f'profiles:\n  - {json.dumps(profile)}\n')
    app = ctx.start()
    try:
        ok = wait_js(app, "document.querySelector('.sidebar-plus-tree-host')", 15)
        ctx.check('sidebar: the sidebar is shown', ok)
        row = "[...document.querySelectorAll('.sidebar-plus-tree-host [data-profile-row]')].find(e => e.textContent.includes('Sidebar SSH'))"
        ok = wait_js(app, f'!!{row}', 10)
        ctx.check('sidebar: the SSH profile is listed', ok)
        ctx.shot('sidebar-profiles')
        app.focus()
        double_click(ctx, app, row_center(app, row))
        ok = wait_js(app, f"{TERM}?.session?.open && {TERM}.profile?.type === 'ssh'", 20)
        ctx.check('sidebar: double-clicking the profile opens an SSH tab', ok)
        ctx.shot('sidebar-ssh-open')
        width = app.js("return Math.round(document.querySelector('.sidebar-plus-tree-host').getBoundingClientRect().width)")
        ctx.check('sidebar: keeps its width', width and width > 200, width)
    finally:
        app.quit()
