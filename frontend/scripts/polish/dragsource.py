"""
A small GTK window that drags files (text/uri-list), for OS-level file drop tests:

    dragsource.py X Y PATH...

Shows a 120x60 button at X,Y; a real pointer drag that starts on it carries PATHs.
"""
import sys
from urllib.parse import quote

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
from gi.repository import Gdk, Gtk  # noqa: E402

x, y, paths = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
uris = ['file://' + quote(p) for p in paths]

win = Gtk.Window(title='dragsource')
win.set_decorated(False)
win.move(x, y)
win.set_default_size(120, 60)
button = Gtk.Button(label='drag me')
button.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, [], Gdk.DragAction.COPY)
button.drag_source_add_uri_targets()


def on_get(widget, context, data, info, time):
    data.set_uris(uris)


button.connect('drag-data-get', on_get)
win.add(button)
win.connect('destroy', Gtk.main_quit)
win.show_all()
print('ready', flush=True)
Gtk.main()
