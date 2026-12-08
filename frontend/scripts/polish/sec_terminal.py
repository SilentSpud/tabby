"""Terminal checks: context menu, linkifier clicks, zmodem, OS file drop, toolbar and renderer looks"""
import json
import os
import subprocess
import sys
import time

from sections import APP, TERM, term_text, type_line, wait_js, wait_text

HERE = os.path.dirname(os.path.abspath(__file__))


def cell_xy(app, text):
    """Screen coordinates of the first cell of `text` in the active terminal's viewport"""
    pos = app.js(f'''const t = {TERM}; const p = h.findInViewport(t, {text!r}); if (!p) return null;
        const c = h.cellPosition(t, p.col, p.row); return [c.x, c.y]''')
    return app.client_to_screen(*pos) if pos else None


def center_xy(app, selector):
    xy = app.js(f'''const e = document.querySelector({selector!r}); if (!e) return null; const r = e.getBoundingClientRect();
        return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]''')
    return app.client_to_screen(*xy) if xy else None


def terminal(ctx):
    files = f'{ctx.work}/files'
    os.makedirs(files)
    payload = os.urandom(200000)
    with open(f'{files}/from-remote.bin', 'wb') as f:
        f.write(payload)
    with open(f'{files}/to-upload.bin', 'wb') as f:
        f.write(payload[::-1])
    os.makedirs(f'{files}/rz-target')
    with open(f'{files}/drop me.txt', 'w') as f:
        f.write('dropped')
    frontend = os.environ.get('POLISH_FRONTEND', 'xterm-webgl')
    ctx.write_config(f'enableWelcomeTab: false\nsidebarPlus:\n  enabled: false\nterminal:\n  frontend: {frontend}\n')
    app = ctx.start()
    d = ctx.display
    try:
        wait_js(app, f'{TERM}?.session?.open')
        time.sleep(1)
        app.focus()
        # The DOM renderer must paint the theme background, not black
        bg = app.js(f'''const t = {TERM}; const el = t.content.nativeElement;
            const rows = el.querySelector('.xterm-rows > div:last-child');
            return [getComputedStyle(el.querySelector('.xterm-viewport')).backgroundColor, rows ? getComputedStyle(rows).backgroundColor : null]''')
        ctx.check(f'terminal ({frontend}): rows are not painted black', bg[1] in (None, 'rgba(0, 0, 0, 0)'), bg)

        # Context menu: native GTK menu from a real right click; pick "Paste" with the keyboard
        app.js("""const p = h.get(h.core.PlatformService); h.state.menus = []; const orig = p.popupContextMenu.bind(p);
            p.popupContextMenu = (menu, event) => { h.state.menus.push(menu.map(x => x.type === 'separator' ? '---' : [x.label, x.enabled !== false, !!x.submenu]));
                return orig(menu, event) }; return 1""")
        app.js("h.get(h.core.PlatformService).setClipboard({ text: 'echo from-menu-$((2*21))' }); return 1")
        x, y = center_xy(app, '.content-tab-active .xterm-screen')
        d.click(x, y, button=3)
        time.sleep(0.8)
        menu = app.js('return h.state.menus[0] ?? null')
        ctx.check('terminal: right click opens the context menu', bool(menu), menu)
        ctx.shot('terminal-context-menu')
        if menu:
            items = [m for m in menu if m != '---' and m[1]]
            labels = [m[0] for m in items]
            if 'Paste' in labels:
                d.key(*(['Down'] * (labels.index('Paste') + 1)), 'Return')
                time.sleep(0.5)
                d.key('Return')
                ctx.check('terminal: context menu "Paste" works (keyboard in the native menu)', wait_text(app, 'from-menu-42'), labels)
            else:
                d.key('Escape')
                ctx.check('terminal: context menu has "Paste"', False, labels)

        # Linkifier: a plain click on a URL in the live terminal
        app.js("""const p = h.get(h.core.PlatformService); h.state.opened = [];
            p.openExternal = async url => { h.state.opened.push(url) }; return 1""")
        type_line(ctx, 'clear; echo https://example.com/polish-$((40+2))')
        wait_text(app, 'https://example.com/polish-42')
        time.sleep(0.3)
        xy = cell_xy(app, 'https://example.com/polish-42')
        d.xdo('mousemove', xy[0] + 40, xy[1])
        time.sleep(0.5)
        hover = app.js(f"return !!{TERM}.content.nativeElement.querySelector('.xterm-cursor-pointer, .xterm-screen.xterm-cursor-pointer')"
                       " || getComputedStyle(h.activeTerm().content.nativeElement.querySelector('.xterm-screen')).cursor")
        ctx.shot('terminal-link-hover')
        d.click(xy[0] + 40, xy[1])
        opened = wait_js(app, 'h.state.opened.length ? JSON.stringify(h.state.opened) : null', 3)
        opened = json.loads(opened) if opened else opened
        ctx.check('terminal: clicking a URL opens it (linkifier)', opened == ['https://example.com/polish-42'], [opened, hover])

        # ZMODEM: sz (download into a chosen file), rz (upload a chosen file)
        target = f'{files}/received.bin'
        app.js(f"""const p = h.get(h.core.PlatformService); const d = p.startDownload.bind(p), u = p.startUpload.bind(p);
            p.startDownload = (name, mode, size) => d(name, mode, size, {target!r});
            p.startUpload = (options) => u(options, [{files + '/to-upload.bin'!r}]); return 1""")
        type_line(ctx, f"clear; cd '{files}' && sz -b from-remote.bin")
        time.sleep(1.5)
        ctx.shot('terminal-zmodem-accept')
        d.key('Return')  # the native "Accept a ZMODEM session?" box; Accept is the default
        ok = False
        for _ in range(160):
            if os.path.exists(target) and os.path.getsize(target) == len(payload):
                ok = True
                break
            time.sleep(0.25)
        time.sleep(0.5)
        ok = ok and open(target, 'rb').read() == payload
        ctx.check('terminal: zmodem `sz` download arrives intact', ok, os.path.getsize(target) if os.path.exists(target) else None)
        wait_text(app, 'Complete', 5)
        ctx.shot('terminal-zmodem-done')
        type_line(ctx, "clear; cd rz-target && rz -b")
        time.sleep(1.5)
        d.key('Return')
        up = f'{files}/rz-target/to-upload.bin'
        ok = False
        for _ in range(160):
            if os.path.exists(up) and os.path.getsize(up) == len(payload):
                ok = True
                break
            time.sleep(0.25)
        time.sleep(0.5)
        ctx.check('terminal: zmodem `rz` upload arrives intact', ok and open(up, 'rb').read() == payload[::-1],
                  os.path.getsize(up) if os.path.exists(up) else term_text(app)[-1200:])
        wait_text(app, 'Complete', 5)
        time.sleep(0.5)

        # OS file drop (XDND from a GTK window) onto the terminal
        type_line(ctx, 'clear')
        d.type('echo dropped:')
        src = subprocess.Popen([sys.executable, f'{HERE}/dragsource.py', '1080', '300', f'{files}/drop me.txt'],
                               env=d.env, stdout=subprocess.PIPE, text=True)
        src.stdout.readline()
        time.sleep(1)
        sx, sy = 1140, 330
        tx, ty = center_xy(app, '.content-tab-active .xterm-screen')
        d.xdo('mousemove', sx, sy)
        time.sleep(0.3)
        d.xdo('mousedown', 1)
        for i in range(1, 21):
            d.xdo('mousemove', int(sx + (tx - sx) * i / 20), int(sy + (ty - sy) * i / 20))
            time.sleep(0.05)
        time.sleep(0.5)
        d.xdo('mouseup', 1)
        time.sleep(1)
        src.terminate()
        app.focus()
        d.key('Return')
        want = f'dropped:{files}/drop me.txt'
        ok = wait_js(app, f"h.bufferText({TERM}).replace(/\\n/g, '').includes({want!r})", 5)
        ctx.check('terminal: an OS file drop types the quoted path', ok, term_text(app)[-300:])
        ctx.shot('terminal-after-drop')
    finally:
        app.quit()


def toolbar(ctx):
    """Terminal toolbar layout (ui-core's `.content` rule leaked into it) on a telnet tab"""
    echo = ctx.fx.echo_server()
    ctx.write_config('enableWelcomeTab: false\nsidebarPlus:\n  enabled: false\n')
    app = ctx.start()
    try:
        wait_js(app, f'{APP}.tabs.length > 0')
        app.js(f"""h.state.tab = await h.get(h.core.ProfilesService).openNewTabForProfile({{ type: 'telnet', name: 'Echo',
            options: {{ host: '127.0.0.1', port: {echo}, inputMode: null, outputNewlines: null }} }}); return 1""")
        wait_js(app, f'{TERM}?.session?.open')
        app.js(f'{TERM}.togglePinToolbar(); return 1')
        time.sleep(0.8)
        layout = app.js(f"""const tb = {TERM}.hostElement.querySelector('.terminal-toolbar > .content');
            return {{ dir: getComputedStyle(tb).flexDirection, height: Math.round(tb.getBoundingClientRect().height),
                     centres: [...tb.children].map(c => {{ const r = c.getBoundingClientRect(); return Math.round(r.top + r.height / 2) }}) }}""")
        centres = layout['centres']
        ctx.check('toolbar: items in one row', layout['dir'] == 'row' and max(centres) - min(centres) <= 4 and layout['height'] <= 40, layout)
        ctx.shot('toolbar-telnet')
    finally:
        app.quit()
