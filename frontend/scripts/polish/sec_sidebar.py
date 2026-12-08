"""Sidebar checks: profile tree, SFTP browse of the active SSH tab, paste of files copied in the file manager"""
import json
import os
import subprocess
import sys
import time

from sec_app import click_el
from sections import TERM, wait_js

HERE = os.path.dirname(os.path.abspath(__file__))


def row_center(app, selector_js, dx=None):
    return app.js(f"""const e = {selector_js}; if (!e) return null; const r = e.getBoundingClientRect();
        return [Math.round({'r.x + r.width / 2' if dx is None else f'r.x + {dx}'}), Math.round(r.y + r.height / 2)]""")


def double_click(ctx, app, xy):
    ctx.display.xdo('mousemove', *app.client_to_screen(*xy))
    time.sleep(0.1)
    ctx.display.xdo('click', '--repeat', '2', '--delay', '80', '1')


def sidebar(ctx):
    """Sidebar: profile tree, SFTP browse of the active SSH tab, paste of files copied in the file manager"""
    port = ctx.fx.sshd()
    user = os.environ.get('USER') or 'root'
    key = f'{ctx.work}/id'
    remote = f'{ctx.work}/remote'
    os.makedirs(f'{remote}/sub')
    for name, text in (('a.txt', 'A'), ('sub/b.txt', 'B')):
        with open(f'{remote}/{name}', 'w') as f:
            f.write(text)
    os.makedirs(f'{ctx.work}/local')
    upload = f'{ctx.work}/local/up load.txt'
    with open(upload, 'w') as f:
        f.write('uploaded from the clipboard')
    profile = {'type': 'ssh', 'name': 'Sidebar SSH', 'id': 'ssh:sidebar-probe', 'options': {
        'host': '127.0.0.1', 'port': port, 'user': user, 'auth': 'publicKey', 'privateKeys': [f'file://{key}'], 'reuseSession': False}}
    ctx.write_config('enableWelcomeTab: false\nssh:\n  verifyHostKeys: false\nsidebarPlus:\n  enabled: true\n  sftpClipboard: true\n'
                     f'profiles:\n  - {json.dumps(profile)}\n')
    app = ctx.start()
    d = ctx.display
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
        click_el(ctx, app, '.view-mode-tab[title="SFTP of the active session"]')
        ok = wait_js(app, "document.querySelector('.sftp-row[data-path]')", 20)
        ctx.check('sidebar: the SFTP view lists the remote home', ok)
        click_el(ctx, app, '.sftp-tool[title="Type the path by hand"]')
        time.sleep(0.4)
        d.key('ctrl+a')
        d.type(remote)
        d.key('Return')
        ok = wait_js(app, f"document.querySelector('.sftp-row[data-path=\"{remote}/a.txt\"]') && document.querySelector('.sftp-row[data-path=\"{remote}/sub\"]')", 10)
        ctx.check('sidebar: typing a path browses that directory', ok,
                  app.js("return [...document.querySelectorAll('.sftp-row[data-path]')].map(e => e.dataset.path).slice(0, 8)"))
        ctx.shot('sidebar-sftp')
        double_click(ctx, app, row_center(app, f"document.querySelector('.sftp-row[data-path=\"{remote}/sub\"]')", dx=40))
        ok = wait_js(app, f"document.querySelector('.sftp-row[data-path=\"{remote}/sub/b.txt\"]')", 10)
        ctx.check('sidebar: double-clicking a folder opens it', ok)
        # Copy a local file in "the file manager", paste it in the panel
        holder = subprocess.Popen([sys.executable, f'{HERE}/cliphold.py', upload], env=d.env, stdout=subprocess.PIPE, text=True)
        ctx.fx.procs.append(holder)
        ctx.check('sidebar: test clipboard owner is ready', holder.stdout.readline().strip() == 'ready')
        files = app.js("return await window.__TAURI_INTERNALS__.invoke('clipboard_read_files')")
        ctx.check('sidebar: clipboard_read_files returns the copied file', files == [upload], files)
        xy = app.js("""const r = document.querySelector('.sftp-body').getBoundingClientRect();
            return [Math.round(r.x + r.width / 2), Math.round(r.bottom - 20)]""")
        d.click(*app.client_to_screen(*xy), button=3)
        time.sleep(0.5)
        ctx.shot('sidebar-sftp-menu')
        ok = click_el(ctx, app, '.sftp-floating-menu .menu-item', 'Paste')
        ctx.check('sidebar: the panel context menu offers Paste', ok)
        dest = f'{remote}/sub/up load.txt'
        for _ in range(40):
            if os.path.exists(dest):
                break
            time.sleep(0.25)
        ok = os.path.exists(dest) and open(dest).read() == 'uploaded from the clipboard'
        ctx.check('sidebar: pasting files copied in the file manager uploads them', ok)
        ok = wait_js(app, f"document.querySelector('.sftp-row[data-path=\"{dest}\"]')", 10)
        ctx.check('sidebar: the pasted file is listed', ok)
        ctx.shot('sidebar-sftp-pasted')
    finally:
        app.quit()
