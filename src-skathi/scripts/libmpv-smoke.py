"""Plays files through a libmpv with no window and no sound, and says what it decoded.

    python libmpv-smoke.py LIB_DIR OUT_DIR FILE [FILE ...]

LIB_DIR holds libmpv-2.dll (Windows) or libmpv.dylib (macOS) and what it loads. Each FILE is played
to its end with vo=null and ao=null, and must reach it: the decoders, the demuxer and the filters
behind it ran. A FILE may be an mpv source such as `av://lavfi:color=…` (libavdevice's lavfi input,
the onboarding demo's way in). Then one frame of the first FILE is written with vo=image as PNG and
as JPEG into OUT_DIR: the encoders mpv's screenshots use. Exits non-zero on the first failure.

Used by .github/workflows/windows-libs-v2.yml on the Windows library set; nothing of the player.
"""

import ctypes
import os
import sys
import time

MPV_EVENT_SHUTDOWN = 1
MPV_EVENT_LOG_MESSAGE = 2
MPV_EVENT_END_FILE = 7
MPV_EVENT_FILE_LOADED = 8
MPV_END_FILE_REASON_EOF = 0


class Event(ctypes.Structure):
    _fields_ = [
        ("event_id", ctypes.c_int),
        ("error", ctypes.c_int),
        ("reply_userdata", ctypes.c_uint64),
        ("data", ctypes.c_void_p),
    ]


class EndFile(ctypes.Structure):
    _fields_ = [("reason", ctypes.c_int), ("error", ctypes.c_int)]


class LogMessage(ctypes.Structure):
    _fields_ = [("prefix", ctypes.c_char_p), ("level", ctypes.c_char_p), ("text", ctypes.c_char_p)]


def load(lib_dir):
    if sys.platform == "win32":
        os.add_dll_directory(lib_dir)
        name = "libmpv-2.dll"
    else:
        name = "libmpv.dylib"
    mpv = ctypes.CDLL(os.path.join(lib_dir, name))
    mpv.mpv_create.restype = ctypes.c_void_p
    mpv.mpv_initialize.argtypes = [ctypes.c_void_p]
    mpv.mpv_set_option_string.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p]
    mpv.mpv_command.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_char_p)]
    mpv.mpv_wait_event.argtypes = [ctypes.c_void_p, ctypes.c_double]
    mpv.mpv_wait_event.restype = ctypes.POINTER(Event)
    mpv.mpv_get_property_string.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    mpv.mpv_get_property_string.restype = ctypes.c_void_p
    mpv.mpv_free.argtypes = [ctypes.c_void_p]
    mpv.mpv_terminate_destroy.argtypes = [ctypes.c_void_p]
    mpv.mpv_request_log_messages.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    mpv.mpv_error_string.restype = ctypes.c_char_p
    return mpv


def prop(mpv, h, name):
    p = mpv.mpv_get_property_string(h, name.encode())
    if not p:
        return None
    try:
        return ctypes.cast(p, ctypes.c_char_p).value.decode("utf-8", "replace")
    finally:
        mpv.mpv_free(p)


def command(mpv, h, *args):
    arr = (ctypes.c_char_p * (len(args) + 1))(*[a.encode() for a in args], None)
    err = mpv.mpv_command(h, arr)
    if err < 0:
        raise RuntimeError(f"{args[0]}: {mpv.mpv_error_string(err).decode()}")


def session(mpv, options):
    h = mpv.mpv_create()
    if not h:
        raise RuntimeError("mpv_create failed")
    for k, v in {"config": "no", "terminal": "no", "ao": "null", "audio-display": "no", **options}.items():
        err = mpv.mpv_set_option_string(h, k.encode(), v.encode())
        if err < 0:
            raise RuntimeError(f"option {k}={v}: {mpv.mpv_error_string(err).decode()}")
    if mpv.mpv_initialize(h) < 0:
        raise RuntimeError("mpv_initialize failed")
    mpv.mpv_request_log_messages(h, b"warn")
    return h


def play(mpv, h, source, timeout=60.0):
    """Loads `source` and waits for its end. Returns what mpv said about it once loaded."""
    command(mpv, h, "loadfile", source)
    seen = {}
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        ev = mpv.mpv_wait_event(h, 1.0).contents
        if ev.event_id == MPV_EVENT_LOG_MESSAGE:
            m = ctypes.cast(ev.data, ctypes.POINTER(LogMessage)).contents
            print(f"    [{m.prefix.decode()}] {m.text.decode('utf-8', 'replace').rstrip()}")
        elif ev.event_id == MPV_EVENT_FILE_LOADED:
            for name in ("file-format", "video-codec", "audio-codec-name", "audio-params/channel-count",
                         "track-list/count", "duration", "hwdec-current", "current-ao", "current-vo"):
                seen[name] = prop(mpv, h, name)
        elif ev.event_id == MPV_EVENT_END_FILE:
            end = ctypes.cast(ev.data, ctypes.POINTER(EndFile)).contents
            if end.reason != MPV_END_FILE_REASON_EOF:
                raise RuntimeError(f"{source}: ended with reason {end.reason}, error {end.error}")
            if not seen:
                raise RuntimeError(f"{source}: ended without loading")
            return seen
        elif ev.event_id == MPV_EVENT_SHUTDOWN:
            raise RuntimeError("mpv shut down")
    raise RuntimeError(f"{source}: no end within {timeout} s")


def main(lib_dir, out_dir, files):
    mpv = load(lib_dir)
    h = session(mpv, {"vo": "null"})
    print(f"mpv {prop(mpv, h, 'mpv-version')}, FFmpeg {prop(mpv, h, 'ffmpeg-version')}")
    print(f"configuration: {prop(mpv, h, 'mpv-configuration')}")
    try:
        for f in files:
            seen = play(mpv, h, f)
            print(f"played {f}: " + ", ".join(f"{k}={v}" for k, v in seen.items()))
    finally:
        mpv.mpv_terminate_destroy(h)

    # vo=image writes each frame through the encoder mpv's screenshots use for that format.
    for fmt in ("png", "jpg"):
        target = os.path.join(out_dir, fmt)
        os.makedirs(target, exist_ok=True)
        h = session(mpv, {"vo": "image", "vo-image-format": fmt, "vo-image-outdir": target, "frames": "1"})
        try:
            play(mpv, h, files[0])
        finally:
            mpv.mpv_terminate_destroy(h)
        written = [n for n in os.listdir(target) if os.path.getsize(os.path.join(target, n)) > 0]
        if not written:
            raise RuntimeError(f"vo=image wrote no {fmt}")
        print(f"wrote {fmt}: {written[0]} ({os.path.getsize(os.path.join(target, written[0]))} bytes)")


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    try:
        main(sys.argv[1], sys.argv[2], sys.argv[3:])
    except RuntimeError as e:
        sys.exit(f"libmpv-smoke: {e}")
