"""Hide and restore the X11 cursor while a desktop session is being controlled."""

import ctypes
import ctypes.util
import sys


def main():
    x11_path = ctypes.util.find_library("X11")
    xfixes_path = ctypes.util.find_library("Xfixes")
    if not x11_path or not xfixes_path:
        raise RuntimeError("X11 cursor hiding requires libX11 and libXfixes.")

    x11 = ctypes.CDLL(x11_path)
    xfixes = ctypes.CDLL(xfixes_path)
    x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
    x11.XOpenDisplay.restype = ctypes.c_void_p
    x11.XDefaultScreen.argtypes = [ctypes.c_void_p]
    x11.XDefaultScreen.restype = ctypes.c_int
    x11.XRootWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
    x11.XRootWindow.restype = ctypes.c_ulong
    x11.XFlush.argtypes = [ctypes.c_void_p]
    x11.XCloseDisplay.argtypes = [ctypes.c_void_p]
    xfixes.XFixesHideCursor.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    xfixes.XFixesShowCursor.argtypes = [ctypes.c_void_p, ctypes.c_ulong]

    display = x11.XOpenDisplay(None)
    if not display:
        raise RuntimeError("Could not connect to the Linux desktop X11 display.")

    root = x11.XRootWindow(display, x11.XDefaultScreen(display))
    try:
        xfixes.XFixesHideCursor(display, root)
        x11.XFlush(display)
        print("CURSOR_HIDDEN", flush=True)
        for _ in sys.stdin:
            pass
    finally:
        xfixes.XFixesShowCursor(display, root)
        x11.XFlush(display)
        x11.XCloseDisplay(display)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr, flush=True)
        sys.exit(1)
