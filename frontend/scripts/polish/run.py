#!/usr/bin/env python3
"""
w3-polish real-app checks (docs/migration/notes/w3-polish.md).

    python3 frontend/scripts/polish/run.py [section ...] [--shots DIR]

Needs target/debug/tabby (custom-protocol, with frontend/dist built), Xvfb, xdotool,
ImageMagick `import`, dbus-daemon, /usr/sbin/sshd, ssh-agent, lrzsz, x11-utils, python3-asyncssh.
Prints one line per check and writes `report.json` into the work directory.
"""
import json
import os
import sys
import tempfile
import time
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import App, Display, Fixtures  # noqa: E402
import sections  # noqa: E402

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))


class Ctx:
    def __init__(self, work, shots):
        self.work = work
        self.shots = shots
        self.results = {}
        self.display = Display(work)
        self.fx = Fixtures(work)
        self.home = f'{work}/home'
        os.makedirs(self.home, exist_ok=True)
        with open(f'{self.home}/.bashrc', 'w') as f:
            f.write("PS1='$ '\nunset PROMPT_COMMAND\n")

    def write_config(self, text):
        os.makedirs(f'{self.work}/cfg/tabby', exist_ok=True)
        with open(f'{self.work}/cfg/tabby/config.yaml', 'w') as f:
            f.write(text)

    def read_config(self):
        with open(f'{self.work}/cfg/tabby/config.yaml') as f:
            return f.read()

    def start(self, extra_env=None, args=(), log_name='app.log'):
        env = {'HOME': self.home, 'SHELL': '/bin/bash', **(extra_env or {})}
        return App(self.display, self.work, env, args=args, log_name=log_name)

    def check(self, name, ok, detail=None):
        self.results[name] = {'ok': bool(ok), 'detail': detail}
        print(f"{'PASS' if ok else 'FAIL'} {name}" + (f'  {detail!r}'[:300] if detail is not None else ''), flush=True)
        return ok

    def shot(self, name):
        if self.shots:
            time.sleep(0.4)
            self.display.shot(os.path.join(self.shots, f'{name}.png'))


def main():
    args = sys.argv[1:]
    shots = None
    if '--shots' in args:
        i = args.index('--shots')
        shots = os.path.abspath(args[i + 1])
        del args[i:i + 2]
    names = args or sections.ALL
    # Outside the repo (ESLint, short socket paths); POLISH_WORK overrides
    base = os.environ.get('POLISH_WORK') or os.path.join(tempfile.gettempdir(), 'tabby-polish')
    os.makedirs(base, exist_ok=True)
    failed = False
    for name in names:
        work = tempfile.mkdtemp(dir=base, prefix=f'{name}-')
        ctx = Ctx(work, shots)
        print(f'== {name} ({work})', flush=True)
        try:
            sections.find(name)(ctx)
        except Exception as e:
            traceback.print_exc()
            ctx.check(f'{name}: no exception', False, str(e)[:500])
        finally:
            ctx.fx.close()
            ctx.display.close()
        with open(f'{work}/report.json', 'w') as f:
            json.dump(ctx.results, f, indent=2, default=repr)
        failed = failed or not all(r['ok'] for r in ctx.results.values())
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
