"""Ad-hoc session: python3 explore.py <script.py>; the script runs with `app`, `d`, `work`, `fx` in scope."""
import os
import sys
import tempfile
import traceback

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import App, Display, Fixtures, echo_roundtrip, free_port  # noqa: E402,F401
import time  # noqa: E402,F401
import json  # noqa: E402,F401

# Outside the repo (ESLint, short socket paths); POLISH_WORK overrides
base = os.environ.get('POLISH_WORK') or os.path.join(tempfile.gettempdir(), 'tabby-polish')
os.makedirs(base, exist_ok=True)
work = tempfile.mkdtemp(dir=base)
os.makedirs(f'{work}/cfg/tabby')
with open(f'{work}/cfg/tabby/config.yaml', 'w') as f:
    f.write(os.environ.get('POLISH_CONFIG', 'enableWelcomeTab: false\n'))
d = Display(work)
fx = Fixtures(work)
app = None
try:
    src = open(sys.argv[1]).read()
    exec(compile(src, sys.argv[1], 'exec'))
except Exception:
    traceback.print_exc()
finally:
    if app:
        app.quit()
    fx.close()
    d.close()
    print('work:', work)
