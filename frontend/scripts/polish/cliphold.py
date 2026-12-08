"""Owns the X11 CLIPBOARD with a `text/uri-list` of the given paths, like a file manager's Copy.
Usage: python3 cliphold.py FILE... (runs until killed; prints `ready` once it owns the clipboard)"""
import os
import sys

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk, GLib, Gtk  # noqa: E402

uris = [GLib.filename_to_uri(os.path.abspath(p), None) for p in sys.argv[1:]]
payload = ('\r\n'.join(uris) + '\r\n').encode()
target = Gdk.Atom.intern('text/uri-list', False)
gnome = Gdk.Atom.intern('x-special/gnome-copied-files', False)

w = Gtk.Invisible()


def on_get(widget, data, info, time_):
    if data.get_target() == gnome:
        data.set(gnome, 8, ('copy\n' + '\n'.join(uris)).encode())
    else:
        data.set(target, 8, payload)


w.connect('selection-get', on_get)
w.connect('selection-clear-event', lambda *_: Gtk.main_quit())
Gtk.selection_add_target(w, Gdk.SELECTION_CLIPBOARD, target, 0)
Gtk.selection_add_target(w, Gdk.SELECTION_CLIPBOARD, gnome, 1)
if not Gtk.selection_owner_set(w, Gdk.SELECTION_CLIPBOARD, Gdk.CURRENT_TIME):
    sys.exit('could not own the clipboard')
print('ready', flush=True)
Gtk.main()
