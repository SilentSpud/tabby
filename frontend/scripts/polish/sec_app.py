"""App-level checks: tab recovery across restarts, vault, plugins, network fetches, sidebar SFTP"""
import json
import os
import subprocess
import time

from sections import APP, TERM, term_text, type_line, wait_js, wait_text

LEAVES = f"""return {APP}.tabs.map(t => {{
    const leaves = t.getAllTabs ? t.getAllTabs() : [t]
    return {{ title: t.title, leaves: leaves.map(l => ({{ tag: l.constructor.hostTag, title: l.title,
        cwd: l.profile?.options?.cwd ?? null, open: !!l.session?.open, profile: l.profile?.type ?? null }})) }}
}})"""


def recovery(ctx):
    """Each tab type comes back after a restart: local (cwd), split, SSH, telnet, serial"""
    port = ctx.fx.sshd()
    echo = ctx.fx.echo_server()
    tty = f'{ctx.work}/ttyS0'
    ctx.fx.bg(['socat', f'pty,raw,echo=0,link={tty}', 'exec:cat,pty,raw,echo=0'])
    for _ in range(50):
        if os.path.exists(tty):
            break
        time.sleep(0.1)
    user = os.environ.get('USER') or 'root'
    key = f'{ctx.work}/id'
    os.makedirs(f'{ctx.work}/cwd-test')
    ctx.write_config('enableWelcomeTab: false\nsidebarPlus:\n  enabled: false\nssh:\n  verifyHostKeys: false\n')
    app = ctx.start()
    try:
        wait_js(app, f'{TERM}?.session?.open')
        time.sleep(0.5)
        app.focus()
        type_line(ctx, f"cd '{ctx.work}/cwd-test'")
        time.sleep(0.5)
        ctx.display.key('ctrl+shift+s')
        wait_js(app, f'{APP}.activeTab.getAllTabs().length === 2')
        profiles = [
            {'type': 'ssh', 'name': 'Rec SSH', 'options': {'host': '127.0.0.1', 'port': port, 'user': user, 'auth': 'publicKey',
                                                         'privateKeys': [f'file://{key}'], 'reuseSession': False}},
            {'type': 'telnet', 'name': 'Rec Telnet', 'options': {'host': '127.0.0.1', 'port': echo, 'inputMode': None, 'outputNewlines': None}},
            {'type': 'serial', 'name': 'Rec Serial', 'options': {'port': tty, 'baudrate': 9600}},
        ]
        for p in profiles:
            app.js(f'await h.get(h.core.ProfilesService).openNewTabForProfile({json.dumps(p)}); return 1')
            wait_js(app, f'{TERM}?.session?.open', 20)
        time.sleep(2)
        before = app.js(LEAVES)
        ctx.check('recovery: tabs before restart', len(before) == 4, before)
    finally:
        app.quit()
    app = ctx.start(log_name='app2.log')
    try:
        after = wait_js(app, f'{APP}.tabs.length >= 4', 20) and app.js(LEAVES)
        ctx.check('recovery: same number of tabs after restart', after and len(after) == 4, after)
        if after:
            tags = [[leaf['tag'] for leaf in t['leaves']] for t in after]
            ctx.check('recovery: tab types in order (split of 2 local, ssh, telnet, serial)',
                      tags == [['terminaltab', 'terminaltab'], ['ssh-tab'], ['telnet-tab'], ['serial-tab']], tags)
            cwd = after[0]['leaves'][0]['cwd']
            ctx.check('recovery: the local tab reopens in its last directory', cwd == f'{ctx.work}/cwd-test', cwd)
            # As before, a background tab starts its session when it is first shown
            for i in range(4):
                app.js(f'{APP}.selectTab({APP}.tabs[{i}]); return 1')
                time.sleep(1)
            app.js(f'const t = {APP}.tabs[0]; {APP}.selectTab(t); for (const l of t.getAllTabs()) t.focus(l); return 1')
            ok = wait_js(app, f"{APP}.tabs.every(t => (t.getAllTabs ? t.getAllTabs() : [t]).every(l => l.session?.open))", 25)
            ctx.check('recovery: every recovered session is connected', ok, app.js(LEAVES))
        ctx.shot('recovery-after-restart')
    finally:
        app.quit()


def click_el(ctx, app, selector, text=None, button=1):
    """Real pointer click on the first visible element matching `selector` (and containing `text`)"""
    xy = app.js(f"""const els = [...document.querySelectorAll({selector!r})].filter(e => e.getClientRects().length
            && ({json.dumps(text)} === null || e.textContent.includes({json.dumps(text)})));
        if (!els.length) return null; const r = els[0].getBoundingClientRect();
        return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]""")
    if not xy:
        return False
    ctx.display.click(*app.client_to_screen(*xy), button=button)
    return True


def vault(ctx):
    """Set a master passphrase in Settings > Vault, store an SSH password in it, restart, unlock it"""
    auth_port = ctx.fx.asyncssh_server()
    ctx.write_config('enableWelcomeTab: false\nsidebarPlus:\n  enabled: false\nssh:\n  verifyHostKeys: false\n')
    profile = {'type': 'ssh', 'name': 'Vault SSH', 'id': 'ssh:vault-probe', 'options': {
        'host': '127.0.0.1', 'port': auth_port, 'user': 'pw', 'auth': 'password', 'reuseSession': False}}
    app = ctx.start()
    d = ctx.display
    try:
        wait_js(app, f'{TERM}?.session?.open')
        app.focus()
        d.key('ctrl+comma')
        ctx.check('vault: Ctrl-, opens settings', wait_js(app, "document.querySelector('.settings-tab')", 5))
        time.sleep(0.5)
        click_el(ctx, app, '.settings-tab .nav-link', 'Vault')
        ok = wait_js(app, "[...document.querySelectorAll('.settings-tab button')].some(b => b.textContent.includes('Set master passphrase') && b.getClientRects().length)", 5)
        ctx.check('vault: the Vault page offers "Set master passphrase"', ok)
        ctx.shot('vault-page')
        click_el(ctx, app, '.settings-tab button', 'Set master passphrase')
        ok = wait_js(app, "document.querySelector('.modal input')", 5)
        ctx.check('vault: the passphrase modal opens', ok)
        time.sleep(0.4)
        d.type('correct horse')
        ctx.shot('vault-set-passphrase')
        click_el(ctx, app, '.modal button', 'Set passphrase')
        ok = wait_js(app, "!document.querySelector('.modal') && h.get(h.core.VaultService).isEnabled()", 10)
        ctx.check('vault: enabled after setting the passphrase', ok)
        time.sleep(1)
        cfg = ctx.read_config()
        ctx.check('vault: config.yaml holds the encrypted vault', 'vault:' in cfg and 'correct horse' not in cfg, cfg[cfg.find('vault:'):][:200])
        ctx.shot('vault-enabled')
        # The SSH password store goes to the vault when it is enabled
        before = ctx.read_config()
        app.js(f"""const ps = h.get(h.ssh.PasswordStorageService); await ps.savePassword({json.dumps(profile)}, 's3cret', 'pw'); return 1""")
        # Writing asks for the passphrase (it is not remembered from setting it, as before)
        if wait_js(app, "[...document.querySelectorAll('.modal h3')].some(x => x.textContent.includes('Vault is locked'))", 5):
            app.focus()
            time.sleep(0.4)
            d.type('correct horse')
            d.key('Return')
        time.sleep(1.5)
        cfg = ctx.read_config()
        ctx.check('vault: storing a secret re-encrypts the vault', cfg != before)
        ctx.check('vault: a saved SSH password is not in the config in clear text', 's3cret' not in cfg)
    finally:
        app.quit()

    app = ctx.start(log_name='app2.log')
    try:
        wait_js(app, f'{APP}.tabs.length > 0')
        app.js(f'await h.get(h.core.ProfilesService).openNewTabForProfile({json.dumps(profile)}); return 1')
        ok = wait_js(app, "[...document.querySelectorAll('.modal h3')].some(x => x.textContent.includes('Vault is locked'))", 20)
        ctx.check('vault: after a restart the saved password asks to unlock the vault', ok)
        ctx.shot('vault-unlock')
        if ok:
            app.focus()
            time.sleep(0.4)
            d.type('correct horse')
            d.key('Return')
        ctx.check('vault: unlocking with the passphrase logs in with the stored password', wait_text(app, 'auth-ok pw via password', 20), term_text(app)[-300:])
        ctx.check('vault: no password prompt was needed', not app.js("return !!document.querySelector('.modal input[type=password]')"))
    finally:
        app.quit()
