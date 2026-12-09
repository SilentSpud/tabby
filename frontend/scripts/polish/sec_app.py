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


FIXTURE_PLUGIN = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'tabby-polish-probe-plugin')
NPM_PLUGIN = os.environ.get('POLISH_NPM_PLUGIN', 'tabby-quick-buttons')


def open_settings_page(ctx, app, page):
    app.focus()
    ctx.display.key('ctrl+comma')
    wait_js(app, "document.querySelector('.settings-tab')", 5)
    time.sleep(0.5)
    click_el(ctx, app, '.settings-tab .nav-link', page)
    time.sleep(0.5)


def plugins(ctx):
    """Install a real npm plugin from Settings > Plugins, load a Solid plugin from the plugins folder, uninstall"""
    import shutil
    ctx.write_config('enableWelcomeTab: false\nsidebarPlus:\n  enabled: false\n')
    app = ctx.start()
    d = ctx.display
    try:
        wait_js(app, f'{TERM}?.session?.open')
        plugins_dir = app.js('return h.get(h.core.BOOTSTRAP_DATA).userPluginsPath')
        ctx.check('plugins: the user plugins folder is known', bool(plugins_dir), plugins_dir)
        open_settings_page(ctx, app, 'Plugins')
        ok = wait_js(app, "document.querySelector('[data-testid=search-available]')", 5)
        ctx.check('plugins: the plugins page opens', ok)
        click_el(ctx, app, '[data-testid=search-available]')
        time.sleep(0.3)
        d.type(NPM_PLUGIN.replace('tabby-', ''))
        name = NPM_PLUGIN.replace('tabby-', '')
        # Wait for the search to settle (spinner gone) with our package listed first
        ok = wait_js(app, f"""document.querySelector('.plugins-settings-tab .input-group-text .fa-search')
            && [...document.querySelectorAll('[data-plugin]')].filter(e => e.getClientRects().length)[0]?.dataset.plugin === '{name}'""", 30)
        ctx.check(f'plugins: searching the npm registry lists {NPM_PLUGIN}', ok)
        ctx.shot('plugins-available')
        click_el(ctx, app, f'[data-plugin="{name}"]')
        time.sleep(0.5)
        click_el(ctx, app, '[data-testid=install]')
        target = os.path.join(plugins_dir, 'node_modules', NPM_PLUGIN, 'package.json')
        for _ in range(120):
            if os.path.exists(target):
                break
            time.sleep(0.5)
        ctx.check(f'plugins: Get installs {NPM_PLUGIN} into the plugins folder', os.path.exists(target), target)
        ok = wait_js(app, f"h.get(h.core.BOOTSTRAP_DATA) && !document.querySelector('.alert-danger')", 5)
        ctx.check('plugins: no install error is shown', ok, app.js("return document.querySelector('.alert-danger')?.textContent ?? null"))
        shutil.copytree(FIXTURE_PLUGIN, os.path.join(plugins_dir, 'node_modules', 'tabby-polish-probe-plugin'))
    finally:
        app.quit()

    app = ctx.start(log_name='app2.log')
    try:
        wait_js(app, f'{APP}.tabs.length > 0', 20)
        ok = wait_js(app, f"[...document.querySelectorAll('body *')].some(e => e.childElementCount === 0 && e.textContent.includes('could not be loaded') && e.textContent.includes('{NPM_PLUGIN}'))", 10)
        ctx.check(f'plugins: {NPM_PLUGIN} (Angular-era) is reported as not loaded, the app still runs', ok,
                  [line for line in app.log_text().splitlines() if NPM_PLUGIN in line][-2:])
        ctx.shot('plugins-after-restart')
        ok = wait_js(app, "globalThis.__polishProbePlugin === 'loaded'", 10)
        ctx.check('plugins: a Solid plugin in the plugins folder loads after a restart', ok, app.js('return globalThis.__polishProbePlugin ?? null'))
        greeting = app.js('return h.get(h.core.ConfigService).store.polishProbePlugin?.greeting ?? null')
        ctx.check("plugins: the plugin's config defaults apply", greeting == 'hello from a plugin', greeting)
        ok = wait_js(app, "document.querySelector('[data-command-id=\"polish-probe:hello\"]')?.getClientRects().length", 5)
        ctx.check("plugins: the plugin's toolbar button is shown", ok)
        if ok:
            click_el(ctx, app, '[data-command-id="polish-probe:hello"]')
            ctx.check("plugins: clicking the plugin's button runs its command", wait_js(app, 'globalThis.__polishProbePluginRan === true', 5))
        d.key('Escape')
        open_settings_page(ctx, app, 'Plugins')
        click_el(ctx, app, '.plugins-settings-tab .nav-link', 'Installed')
        time.sleep(0.5)
        name = NPM_PLUGIN.replace('tabby-', '')
        click_el(ctx, app, '.plugins-settings-tab input[type=text]')
        time.sleep(0.3)
        d.type(name)
        time.sleep(0.5)
        ok = click_el(ctx, app, f'[data-plugin="{name}"]')
        ctx.check(f'plugins: {NPM_PLUGIN} is listed as installed', ok)
        time.sleep(0.5)
        ctx.shot('plugins-installed')
        click_el(ctx, app, '[data-testid=uninstall]')
        gone = os.path.join(plugins_dir, 'node_modules', NPM_PLUGIN)
        for _ in range(60):
            if not os.path.exists(gone):
                break
            time.sleep(0.5)
        ctx.check(f'plugins: Uninstall removes {NPM_PLUGIN} from the plugins folder', not os.path.exists(gone))
        ok = wait_js(app, f"!document.querySelector('[data-plugin=\"{name}\"]')", 5)
        ctx.check('plugins: the uninstalled plugin leaves the Installed list', ok)
    finally:
        app.quit()


def network(ctx):
    """Requests to outside services: GitHub releases (release notes) and the config sync API, through
    Backend.http (`http_request` in Rust, so no CORS), against api.tabby.sh and a local mock sync API"""
    from syncserver import SyncServer
    sync = SyncServer()
    remote = sync.create('Remote probe config', 'terminal:\n  fontSize: 21\nappearance:\n  tabsLocation: bottom\n')
    ctx.write_config('enableWelcomeTab: false\nsidebarPlus:\n  enabled: false\n'
                     f'configSync:\n  host: {sync.url}\n  token: {sync.token}\n  auto: false\n')
    app = ctx.start()
    try:
        wait_js(app, f'{APP}.tabs.length > 0', 20)
        app.js("""const s = h.get(h.core.AppService); const comp = h.settings?.ReleaseNotesComponent;
            if (comp) s.openNewTabRaw({ type: comp }); return !!comp""")
        ok = wait_js(app, "document.querySelectorAll('.release-notes h1').length > 0", 20)
        ctx.check('network: the release notes tab shows releases (Backend.http)', ok)
        ctx.shot('release-notes')

        r = app.js("""try { const r = await h.get(h.core.Backend).http.request({ url: 'https://api.tabby.sh/api/1/user',
            headers: { Authorization: 'Bearer invalid' } }); return { status: r.status } } catch (e) { return { error: String(e), kind: e.kind } }""")
        ctx.check('network: api.tabby.sh answers through Backend.http (no CORS preflight)', isinstance(r.get('status'), int), r)
        r = app.js(f"""try {{ const r = await fetch('{sync.url}/api/1/user', {{ headers: {{ Authorization: 'Bearer x' }} }});
            return {{ status: r.status }} }} catch (e) {{ return {{ error: String(e) }} }}""")
        print(f'INFO network: plain webview fetch to the mock sync API (expected to fail CORS): {r}', flush=True)

        open_settings_page(ctx, app, 'Config sync')
        ok = wait_js(app, "[...document.querySelectorAll('.config-sync-settings-tab .list-group-item')]"
                          ".some(x => x.textContent.includes('Remote probe config'))", 20)
        ctx.check('config sync: the settings page lists the remote configs', ok)
        ctx.check('config sync: the token is shown as valid',
                  wait_js(app, "document.querySelector('.config-sync-settings-tab .fa-check.text-success')", 10))
        ctx.shot('config-sync')

        r = app.js("""const sync = h.get(h.settings.ConfigSyncService)
            const created = await sync.createNewConfig('Created by probe')
            sync.setConfig(created)
            await sync.upload()
            return created.id""")
        uploaded = sync.configs.get(r, {}).get('content', '')
        ctx.check('config sync: upload sends the local config without configSync',
                  'enableWelcomeTab: false' in uploaded and 'configSync' not in uploaded, uploaded[:200])

        app.js(f"""const sync = h.get(h.settings.ConfigSyncService)
            sync.setConfig(await sync.getConfig({remote['id']}))
            await sync.download()
            return true""")
        local = ctx.read_config()
        fs = app.js("return h.get(h.core.ConfigService).store.terminal.fontSize")
        ctx.check('config sync: download applies the remote config and keeps the sync settings',
                  'fontSize: 21' in local and sync.url in local and fs == 21, {'fontSize': fs})

        app.js(f"""const sync = h.get(h.settings.ConfigSyncService)
            await sync.delete({{ id: {r} }}); return true""")
        ctx.check('config sync: delete removes the remote config', r not in sync.configs)
        methods = [x['method'] for x in sync.log]
        # The one OPTIONS is the plain webview fetch above (its CORS preflight); Backend.http sends none
        ctx.check('config sync: every API request carries the token',
                  all(x['auth'] == f'Bearer {sync.token}' for x in sync.log if x['method'] != 'OPTIONS'), methods)
    finally:
        app.quit()
        sync.close()


def alive(pid):
    try:
        with open(f'/proc/{pid}/stat') as f:
            return f.read().split(')')[-1].split()[0] != 'Z'
    except OSError:
        return False


def close(ctx):
    """Closing a tab or the window while a local shell runs a program: the prompt names it (`pty_get_children`)"""
    ctx.write_config('enableWelcomeTab: false\nsidebarPlus:\n  enabled: false\n')
    app = ctx.start()
    d = ctx.display
    try:
        wait_js(app, f'{TERM}?.session?.open')
        time.sleep(0.5)
        # Record every message box, then show the real (native) one
        app.js("""const p = h.get(h.core.PlatformService); h.state.boxes = []; const orig = p.showMessageBox.bind(p);
            p.showMessageBox = async options => { h.state.boxes.push(options); const r = await orig(options); h.state.boxes.at(-1).response = r.response; return r }; return 1""")
        ctx.check('close: an idle shell closes without a prompt',
                  app.js(f'return await {APP}.activeTab.canClose()') is True and app.js('return h.state.boxes.length') == 0)

        # A second tab, so closing the first one leaves the window open
        app.js("const p = h.get(h.core.ProfilesService); await p.openNewTabForProfile((await p.getProfiles()).find(x => x.type === 'local')); return 1")
        wait_js(app, f'{APP}.tabs.length === 2 && {TERM}?.session?.open', 15)
        app.js(f'{APP}.selectTab({APP}.tabs[0]); return 1')
        time.sleep(0.5)
        app.focus()
        type_line(ctx, 'sleep 300')
        children = wait_js(app, f'(await {TERM}.session.getChildProcesses()).length', 10) and \
            app.js(f'return await {TERM}.session.getChildProcesses()')
        ctx.check('close: the session lists the running program by name', bool(children) and children[0]['command'].endswith('sleep'), children)
        sleep_pid = children[0]['pid'] if children else 0
        current = app.js(f'return await {TERM}.getCurrentProcess()')
        ctx.check('close: getCurrentProcess() names it', (current or {}).get('name', '').endswith('sleep'), current)

        # Closing the tab asks; Escape cancels
        app.js(f'{APP}.closeTab({APP}.tabs[0], true); return 1')
        box = wait_js(app, 'h.state.boxes.length === 1', 10) and app.js('return h.state.boxes[0]')
        ctx.check('close: closing the tab asks, naming the program',
                  bool(box) and 'sleep" is still running' in box['message'] and box['buttons'] == ['Kill', 'Cancel'], box)
        time.sleep(1)
        ctx.shot('close-tab-prompt')
        d.key('Escape')
        wait_js(app, "h.state.boxes[0].response !== undefined", 10)
        time.sleep(0.5)
        ctx.check('close: Cancel keeps the tab and the program', app.js(f'return {APP}.tabs.length') == 2 and alive(sleep_pid),
                  app.js('return h.state.boxes[0].response'))

        # Closing the window (the window manager's close, Alt+F4) asks too; Escape keeps it
        app.focus()
        d.key('alt+F4')
        box = wait_js(app, 'h.state.boxes.length === 2', 10) and app.js('return h.state.boxes[1]')
        ctx.check('close: closing the window asks, naming the program', bool(box) and 'sleep" is still running' in box['message'], box)
        time.sleep(1)
        ctx.shot('close-window-prompt')
        d.key('Escape')
        wait_js(app, "h.state.boxes[1].response !== undefined", 10)
        time.sleep(1)
        ctx.check('close: Cancel keeps the window', app.proc.poll() is None and app.js(f'return {APP}.tabs.length') == 2)

        # Kill (the default button) closes the tab and ends the program
        app.js(f'{APP}.closeTab({APP}.tabs[0], true); return 1')
        wait_js(app, 'h.state.boxes.length === 3', 10)
        time.sleep(1)
        d.key('Return')
        ok = wait_js(app, f'{APP}.tabs.length === 1', 10)
        for _ in range(30):
            if not alive(sleep_pid):
                break
            time.sleep(0.2)
        ctx.check('close: Kill closes the tab and ends the program', ok and not alive(sleep_pid), [app.js(f'return {APP}.tabs.length'), alive(sleep_pid)])

        # Window close with a program running: Kill closes the window and ends it
        app.focus()
        type_line(ctx, 'sleep 301')
        children = wait_js(app, f'(await {TERM}.session.getChildProcesses()).length', 10) and \
            app.js(f'return await {TERM}.session.getChildProcesses()')
        sleep_pid = children[0]['pid'] if children else 0
        app.focus()
        d.key('alt+F4')
        wait_js(app, 'h.state.boxes.length === 4', 10)
        box = app.js('return h.state.boxes[3] ?? null')
        time.sleep(1)
        d.key('Return')
        try:
            app.proc.wait(15)
        except subprocess.TimeoutExpired:
            pass
        for _ in range(30):
            if not alive(sleep_pid):
                break
            time.sleep(0.2)
        ctx.check('close: Kill on the window prompt closes the window and ends the program',
                  bool(box) and 'sleep" is still running' in box['message'] and app.proc.poll() is not None and not alive(sleep_pid),
                  [box and box['message'], app.proc.poll(), alive(sleep_pid)])
    finally:
        app.quit()
