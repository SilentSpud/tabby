#!/usr/bin/env python3
"""Headless-ish WebKitGTK probe: load URL, run steps of JS, snapshot PNGs.

usage: webprobe.py URL OUTDIR STEPS.json
STEPS.json: [{"wait": seconds, "js": "expression returning JSON-able", "shot": "name.png",
               "expect": {"key": value, ...}}...]
Runs the steps in order, prints RESULTS and exits non-zero if an `expect`
does not match (each key compared with the step's result).
Needs python3-gi, gir1.2-webkit2-4.1 and python3-gi-cairo; run under xvfb-run.
"""
import json, sys, os
import gi
gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gtk, WebKit2, GLib

url, outdir, steps_file = sys.argv[1], sys.argv[2], sys.argv[3]
steps = json.load(open(steps_file))
os.makedirs(outdir, exist_ok=True)

win = Gtk.Window()
win.set_default_size(1100, 700)
ctx = WebKit2.WebContext.new_ephemeral()
view = WebKit2.WebView.new_with_context(ctx)
s = view.get_settings()
s.set_enable_write_console_messages_to_stdout(True)
s.set_enable_developer_extras(True)
win.add(view)
win.show_all()
results = []
failures = []

def snapshot(name, then):
    def done(v, res):
        try:
            surf = v.get_snapshot_finish(res)
            surf.write_to_png(os.path.join(outdir, name))
        except Exception as e:
            print('SNAPSHOT ERROR', e)
        then()
    view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, done)

def run(i):
    if i >= len(steps):
        print('RESULTS', json.dumps(results))
        for failure in failures:
            print('FAILED', failure)
        Gtk.main_quit()
        return False
    step = steps[i]
    def after_wait():
        def after_js():
            if step.get('shot'):
                snapshot(step['shot'], lambda: run(i + 1))
            else:
                run(i + 1)
        if step.get('js'):
            def done(v, res):
                try:
                    val = v.evaluate_javascript_finish(res)
                    result = json.loads(val.to_json(0)) if val else None
                except Exception as e:
                    result = {'error': str(e)}
                results.append(result)
                for key, value in step.get('expect', {}).items():
                    actual = result.get(key) if isinstance(result, dict) else None
                    if actual != value:
                        failures.append(f'step {i}: {key} = {actual!r}, expected {value!r}')
                after_js()
            src = 'JSON.parse(JSON.stringify((() => { return ' + step['js'] + ' })()))'
            view.evaluate_javascript(src, -1, None, None, None, done)
        else:
            after_js()
        return False
    GLib.timeout_add(int(step.get('wait', 0) * 1000), after_wait)
    return False

view.load_uri(url)
GLib.timeout_add(100, lambda: run(0))
timed_out = []
GLib.timeout_add(120000, lambda: (timed_out.append(True), Gtk.main_quit()))
Gtk.main()
sys.exit(1 if failures or timed_out or len(results) < len([x for x in steps if x.get('js')]) else 0)
