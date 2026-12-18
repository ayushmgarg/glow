"""Checks Glow Helper on the real screen: opens a browser window, changes the laptop's
brightness for a few seconds, and puts it back.

Run:  helper\\build.cmd && python test/test_helper.py
Windows only. Needs: pip install playwright pillow && playwright install chromium
"""
import ctypes
import http.client
import http.server
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

from PIL import ImageGrab
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
EXE = ROOT / "helper" / "GlowHelper.exe"
NOTE = ROOT / "helper" / "restore-brightness.txt"
PAGE = b"""<!doctype html><style>body{margin:0;background:rgb(200,200,200)}
video{position:absolute;left:100px;top:100px;width:480px;height:270px}</style><video id=v muted></video><script>
const c=document.createElement('canvas');c.width=480;c.height=270;const g=c.getContext('2d');
const draw=()=>{g.fillStyle='rgb(60,60,60)';g.fillRect(0,0,480,270);requestAnimationFrame(draw)};draw();
v.srcObject=c.captureStream(30);v.play();</script>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *args):
        pass


results = []


class LastInput(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint), ("time", ctypes.c_uint)]


def last_input():
    """When the real mouse or keyboard was last used. Playwright's input does not count."""
    info = LastInput(ctypes.sizeof(LastInput))
    ctypes.windll.user32.GetLastInputInfo(ctypes.byref(info))
    return info.time


seen_input = last_input()


def check(name, ok, detail=""):
    global seen_input
    results.append(bool(ok))
    used = last_input() != seen_input
    seen_input = last_input()
    note = "  [mouse or keyboard was in use, so this may be interference]" if used and not ok else ""
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}{note}", flush=True)


def backlight():
    out = subprocess.run(
        ["powershell", "-NoProfile", "-Command",
         "(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness).CurrentBrightness"],
        capture_output=True, text=True, check=True)
    return int(out.stdout.split()[0])


def set_backlight(level):
    subprocess.run(["powershell", "-NoProfile", "-Command",
                    "Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods | "
                    f"Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{{Timeout=[uint32]0;Brightness=[byte]{level}}}"],
                   check=True, stdout=subprocess.DEVNULL)


def wait(read, good, seconds=12):
    """Reads until the value is good, and returns the last reading either way."""
    deadline = time.monotonic() + seconds
    while True:
        value = read()
        if good(value) or time.monotonic() > deadline:
            return good(value), value


def near(expected, tolerance):
    return lambda got: all(abs(g - e) <= tolerance for g, e in zip(got, expected))


def start_helper():
    return subprocess.Popen([str(EXE)])


assert EXE.exists(), "run helper\\build.cmd first"
base = backlight()
print(f"brightness before the test: {base}% (please leave the brightness keys alone for a minute)")
assert base <= 80, "turn the brightness down to 80% or less first, so there is room to raise it"

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
port = server.server_port
helper = start_helper()

try:
    with sync_playwright() as p, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
        context = p.chromium.launch_persistent_context(
            profile, channel="chromium", headless=False, no_viewport=True,
            args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}",
                  "--window-position=60,40", "--window-size=1000,620"])
        worker = context.service_workers[0] if context.service_workers else \
            context.wait_for_event("serviceworker")
        page = context.pages[0]
        page.goto(f"http://localhost:{port}/")
        page.bring_to_front()

        def put(**settings):
            worker.evaluate("s => chrome.storage.local.set(s)", {f"site:localhost:{port}": settings})

        def screen(*points):
            shot = ImageGrab.grab(include_layered_windows=True).convert("RGB")
            return [shot.getpixel(p)[0] for p in points]

        def locate():
            """Screen position of the page, from the browser window's own geometry."""
            m = page.evaluate("""() => ({x: screenX, y: screenY, ow: outerWidth, oh: outerHeight,
                iw: innerWidth, ih: innerHeight, zoom: devicePixelRatio})""")
            side = (m["ow"] - m["iw"]) / 2
            return m["x"] + side, m["y"] + m["oh"] - m["ih"] - side

        x, y = locate()
        video, rest = (int(x + 340), int(y + 235)), (int(x + 800), int(y + 400))
        outside = (20, 300)  # whatever is behind the browser window
        ok, got = wait(lambda: screen(video, rest), near([60, 200], 2))
        check("starts untouched", ok, got)
        behind = screen(outside)[0]

        put(boost=50)
        goal = round(base + (100 - base) / 2)
        ok, level = wait(backlight, lambda v: abs(v - goal) <= 1)
        check("backlight really goes up", ok, f"{base}% -> {level}%, want {goal}%")
        keep = (base / goal) ** (1 / 2.2)
        want = [60, 200 * keep, behind * keep]
        ok, got = wait(lambda: screen(video, rest, outside), near(want, 4))
        check("the video keeps its light, the page and other windows are darkened to match", ok,
              f"got {got}, want {[round(w) for w in want]}")
        check("the page still counts as visible", page.evaluate("document.visibilityState") == "visible")

        put(boost=50, dim=80)
        want = [60, 200 * keep * 0.2]
        ok, got = wait(lambda: screen(video, rest), near(want, 4))
        check("'Dim the rest' is not applied twice", ok, f"got {got}, want {[round(w) for w in want]}")

        put(boost=50)
        page.evaluate("document.body.style.height = '3000px'; scrollTo(0, 60)")
        ok, got = wait(lambda: screen((video[0], int(y + 60)), (video[0], int(y + 350))), near([60, 200 * keep], 4))
        check("the bright area follows when the page scrolls", ok, got)
        page.evaluate("scrollTo(0, 0)")

        session = context.new_cdp_session(page)
        window = session.send("Browser.getWindowForTarget")["windowId"]
        session.send("Browser.setWindowBounds", {"windowId": window, "bounds": {"left": 260, "top": 90}})
        wait(locate, lambda v: abs(v[0] - x - 200) < 2)
        mx, my = locate()
        ok, got = wait(lambda: screen((int(mx + 340), int(my + 235)), (int(mx + 800), int(my + 400))),
                       near([60, 200 * keep], 4))
        check("it follows when the window moves", ok, got)

        # Switching tabs is not tested here: Playwright makes background tabs think they are visible.
        session.send("Browser.setWindowBounds", {"windowId": window, "bounds": {"windowState": "minimized"}})
        ok, level = wait(backlight, lambda v: v == base)
        state = session.send("Browser.getWindowBounds", {"windowId": window})["bounds"]["windowState"]
        check("minimising the browser puts the brightness back", ok, f"{level}%, window is {state}")
        session.send("Browser.setWindowBounds", {"windowId": window, "bounds": {"windowState": "normal"}})
        ok, level = wait(backlight, lambda v: abs(v - goal) <= 1)
        check("and coming back raises it again", ok, f"{level}%")

        set_backlight(round(goal * 0.8))  # as if the brightness keys were pressed
        put()
        ok, level = wait(backlight, lambda v: abs(v - base * 0.8) <= 1)
        check("brightness keys used meanwhile carry over", ok, f"{level}%, want {round(base * 0.8)}%")
        set_backlight(base)

        after = []
        for _ in range(3):  # switch off while the screen is still fading up
            put(boost=90)
            wait(backlight, lambda v: v > base + 2)
            put()
            wait(NOTE.exists, lambda there: not there)
            after.append(wait(backlight, lambda v: v == base, 3)[1])
        check("switching off in the middle of a fade does not drift", after == [base] * 3, after)

        put(boost=50)
        wait(backlight, lambda v: abs(v - goal) <= 1)

        check("a note is kept in case of a crash", NOTE.exists())
        helper.kill()
        helper.wait()
        check("after a crash the screen stays raised", abs(backlight() - goal) <= 1)
        put()
        helper = start_helper()
        ok, level = wait(backlight, lambda v: v == base)
        check("the next start puts it back", ok, f"{level}%")
        ok, _ = wait(NOTE.exists, lambda there: not there)
        check("and clears the note", ok)

        put(boost=50)
        ok, level = wait(backlight, lambda v: abs(v - goal) <= 1)
        check("Glow reconnects by itself", ok, f"{level}%")
        context.close()
        ok, level = wait(backlight, lambda v: v == base)
        check("closing the browser puts the brightness back", ok, f"{level}%")

    for who, origin_header in (("a web page", "https://example.com"), ("another extension", "chrome-extension://" + "a" * 32)):
        link = http.client.HTTPConnection("localhost", 47615, timeout=5)
        link.request("GET", "/", headers={
            "Origin": origin_header, "Connection": "Upgrade", "Upgrade": "websocket",
            "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ=="})
        check(f"{who} cannot talk to the helper", link.getresponse().status == 403)
finally:
    helper.kill()
    helper.wait()
    if backlight() != base:
        print(f"restoring {base}%")
        set_backlight(base)
    NOTE.unlink(missing_ok=True)

print(f"brightness after the test: {backlight()}%\n{sum(results)}/{len(results)} passed")
sys.exit(not all(results))
