"""SSH checks: forwards, X11, agent, password and keyboard-interactive auth"""
import json
import os
import time

from harness import echo_roundtrip, free_port
from sections import APP, TERM, term_text, type_line, wait_js, wait_text


def open_profile(app, profile):
    app.js(f'h.state.tab = await h.get(h.core.ProfilesService).openNewTabForProfile({json.dumps(profile)}); return 1')


def ssh(ctx):
    """Port forwards (L/R/D), X11 and agent forwarding against a non-root sshd; password and
    keyboard-interactive auth against an asyncssh server"""
    port = ctx.fx.sshd()
    echo = ctx.fx.echo_server()
    agent = ctx.fx.agent()
    auth_port = ctx.fx.asyncssh_server()
    lport, rport, dport = free_port(), free_port(), free_port()
    user = os.environ.get('USER') or 'root'
    ctx.write_config('enableWelcomeTab: false\nsidebarPlus:\n  enabled: false\nssh:\n  verifyHostKeys: false\n')
    app = ctx.start(extra_env={'SSH_AUTH_SOCK': agent})
    d = ctx.display
    try:
        wait_js(app, f'{APP}.tabs.length > 0')
        open_profile(app, {
            'type': 'ssh', 'name': 'Forwards', 'options': {
                'host': '127.0.0.1', 'port': port, 'user': user, 'auth': 'agent', 'reuseSession': False,
                'x11': True, 'agentForward': True,
                'forwardedPorts': [
                    {'type': 'Local', 'host': '127.0.0.1', 'port': lport, 'targetAddress': '127.0.0.1', 'targetPort': echo, 'description': ''},
                    {'type': 'Remote', 'host': '127.0.0.1', 'port': rport, 'targetAddress': '127.0.0.1', 'targetPort': echo, 'description': ''},
                    {'type': 'Dynamic', 'host': '127.0.0.1', 'port': dport, 'targetAddress': '', 'targetPort': 0, 'description': ''},
                ],
            }})
        ctx.check('ssh: agent auth connects', wait_js(app, f'{TERM}?.session?.open', 20))
        time.sleep(2)
        app.focus()
        for name, fn in [('local (-L)', lambda: echo_roundtrip(lport, b'via-L')),
                         ('remote (-R)', lambda: echo_roundtrip(rport, b'via-R')),
                         ('dynamic SOCKS5 (-D)', lambda: echo_roundtrip(dport, b'via-D', ('127.0.0.1', echo)))]:
            try:
                got = fn()
                ctx.check(f'ssh: {name} forward carries data', got.startswith(b'echo:via-'), got)
            except Exception as e:
                ctx.check(f'ssh: {name} forward carries data', False, repr(e))
        big = os.urandom(300000)
        try:
            got = echo_roundtrip(lport, big)
            ctx.check('ssh: local forward carries 300 KB intact (and half-close)', got.replace(b'echo:', b'') == big, len(got))
        except Exception as e:
            ctx.check('ssh: local forward carries 300 KB intact', False, repr(e))

        type_line(ctx, 'echo agent-keys: $(ssh-add -l | grep -c ED25519)')
        ctx.check('ssh: agent forwarding lists the local key', wait_text(app, 'agent-keys: 1'), term_text(app)[-300:])
        type_line(ctx, 'xdpyinfo >/dev/null && echo x11-ok-$DISPLAY')
        ctx.check('ssh: X11 forwarding reaches the local X server', wait_text(app, 'x11-ok-localhost:5', 15), term_text(app)[-300:])
        type_line(ctx, 'xclock -geometry 160x160+20+620 & sleep 2; echo started')
        wait_text(app, 'started')
        time.sleep(1)
        xc = d.xdo('search', '--onlyvisible', '--class', 'xclock', check=False)
        ctx.check('ssh: a remote X11 app (xclock) opens a window on the local display', bool(xc), xc)
        ctx.shot('ssh-x11-xclock')
        type_line(ctx, 'kill %1')

        # Port forwarding modal, then stop/add forwards at runtime
        app.js(f'{TERM}.showPortForwarding(); return 1')
        ctx.check('ssh: port forwarding modal lists the forwards',
                  wait_js(app, "document.querySelectorAll('.modal .list-group-item').length >= 3", 5),
                  app.js("return [...document.querySelectorAll('.modal .list-group-item')].map(x => x.textContent.trim())"))
        ctx.shot('ssh-port-forwarding-modal')
        # Remove the local forward with its trash button (real click)
        xy = app.js(f"""const item = [...document.querySelectorAll('.modal .list-group-item')].find(x => x.textContent.includes(':{lport}'));
            const r = item.querySelector('button').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]""")
        d.click(*app.client_to_screen(*map(int, xy)))
        time.sleep(0.5)
        try:
            echo_roundtrip(lport, b'x')
            ctx.check('ssh: removing a local forward in the modal closes its port', False)
        except Exception:
            ctx.check('ssh: removing a local forward in the modal closes its port', True)
        # Add a forward through the form: the removed one is put back into the form; change its port
        lport2 = free_port()
        xy = app.js("""const r = document.querySelectorAll('.modal .ssh-port-forwarding-config .input-group input[type=number]')[0].getBoundingClientRect();
            return [r.x + 20, r.y + r.height / 2]""")
        d.click(*app.client_to_screen(*map(int, xy)))
        d.key('ctrl+a')
        d.type(str(lport2))
        xy = app.js("""const b = [...document.querySelectorAll('.modal button')].find(x => x.textContent.includes('Forward port'));
            const r = b.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]""")
        d.click(*app.client_to_screen(*map(int, xy)))
        time.sleep(0.8)
        try:
            ctx.check('ssh: a forward added in the modal works', echo_roundtrip(lport2, b'late').startswith(b'echo:late'))
        except Exception as e:
            ctx.check('ssh: a forward added in the modal works', False, repr(e))
        ctx.shot('ssh-port-forwarding-modal-after')
        d.key('Escape')
        ctx.shot('ssh-forwards-terminal')

        # Password auth: the password prompt modal, typed with the keyboard
        open_profile(app, {'type': 'ssh', 'name': 'Password', 'options': {
            'host': '127.0.0.1', 'port': auth_port, 'user': 'pw', 'auth': 'password', 'reuseSession': False}})
        ok = wait_js(app, "document.querySelector('.modal input[type=password]')", 20)
        ctx.check('ssh: password auth shows the password prompt', ok)
        ctx.shot('ssh-password-prompt')
        if ok:
            app.focus()
            d.type('s3cret')
            d.key('Return')
        ctx.check('ssh: password auth succeeds', wait_text(app, 'auth-ok pw via password', 20), term_text(app)[-300:])
        type_line(ctx, 'hello-pw')
        ctx.check('ssh: password session echoes input', wait_text(app, 'echo: hello-pw'))

        # Keyboard-interactive: the in-tab panel, two prompts
        open_profile(app, {'type': 'ssh', 'name': 'KI', 'options': {
            'host': '127.0.0.1', 'port': auth_port, 'user': 'ki', 'auth': 'keyboardInteractive', 'reuseSession': False}})
        ok = wait_js(app, f"{TERM}.hostElement?.querySelector('.keyboard-interactive-auth-panel input')", 20)
        ctx.check('ssh: keyboard-interactive shows the prompt panel', ok)
        ctx.shot('ssh-keyboard-interactive')
        if ok:
            time.sleep(0.5)
            d.type('blue')
            d.key('Return')
            time.sleep(0.5)
            d.type('42')
            d.key('Return')
        ctx.check('ssh: keyboard-interactive auth succeeds', wait_text(app, 'auth-ok ki via keyboard-interactive', 20), term_text(app)[-300:])
    finally:
        app.quit()
