"""End-to-end check: loads the extension in Chromium and measures real pixels.

Run:  python test/test_glow.py [screenshot-folder]
Needs: pip install playwright pillow && playwright install chromium
"""
import functools
import http.server
import io
import sys
import tempfile
import threading
import time
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOTS = Path(sys.argv[1]) if len(sys.argv) > 1 else None

# A "video" that is one flat dark grey (60,60,60), on a page that is (200,200,200).
PLAYER = """<!doctype html><style>body{margin:0;background:rgb(200,200,200)}
#player{position:absolute;left:100px;top:100px;width:640px;height:360px}
video{width:100%;height:100%;display:block}</style>
<div id=player></div><script>
const c=document.createElement('canvas');c.width=640;c.height=360;const g=c.getContext('2d');
const draw=()=>{g.fillStyle='rgb(60,60,60)';g.fillRect(0,0,640,360);
if(location.search==='?colors'){g.fillStyle='rgb(160,30,30)';g.fillRect(0,0,320,360);
g.fillStyle='rgb(30,30,160)';g.fillRect(320,0,320,360)}requestAnimationFrame(draw)};draw();
if(location.search==='?header'){const h=document.createElement('div');
h.style.cssText='position:fixed;z-index:9;top:0;left:0;right:0;height:56px;background:#fff';
document.body.append(h);document.body.style.height='3000px';scrollTo(0,90)}
if(location.search==='?round'){document.getElementById('player').style.cssText='border-radius:30px;overflow:hidden';
const flat=document.createElement('div');flat.style.cssText='position:absolute;width:100%;height:0';
document.getElementById('player').append(flat)}
const v=document.createElement('video');v.muted=true;v.srcObject=c.captureStream(30);
let home=document.getElementById('player');
if(location.search==='?shadow'){const h=document.createElement('x-player');h.style.cssText='display:block;height:100%';
home.append(h);home=h.attachShadow({mode:'closed'});const s=document.createElement('style');
s.textContent='video{width:100%;height:100%;display:block}';home.append(s)}
const inner=location.search==='?round'&&home.lastChild;(inner||home).append(v);
if(inner)v.style.cssText='width:640px;height:360px';window.v=v;v.play();</script>"""
EMBED = """<!doctype html><style>body{margin:0;background:rgb(200,200,200)}
iframe{position:absolute;left:50px;top:20px;border:5px solid red;width:900px;height:560px}</style>
<iframe allow="fullscreen;autoplay" src="http://127.0.0.1:%d/player"></iframe>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = EMBED % self.server.server_port if self.path == "/embed" else PLAYER
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        # Strict policy, like the big streaming sites.
        self.send_header("Content-Security-Policy",
                         "style-src 'unsafe-inline'; require-trusted-types-for 'script'")
        self.end_headers()
        self.wfile.write(body.encode())

    def log_message(self, *args):
        pass


results = []


def check(name, ok, detail=""):
    results.append(ok)
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}")


def pixels(page, *points):
    """Red value at each (x, y), or another channel with (x, y, channel)."""
    image = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
    return [image.getpixel(p[:2])[p[2] if len(p) > 2 else 0] for p in points]


def settle(page, points, expected, tolerance=4):
    """Wait until the pixels match, and return the last reading either way."""
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        got = pixels(page, *points)
        if all(abs(g - e) <= tolerance for g, e in zip(got, expected)):
            return True, got
        page.wait_for_timeout(50)
    return False, got


def expect(page, name, points, expected):
    ok, got = settle(page, points, expected)
    check(name, ok, f"got {got}, want {expected}")


def shot(page, name):
    if SHOTS:
        page.screenshot(path=str(SHOTS / f"{name}.png"))


VIDEO, PAGE = (400, 280), (900, 600)

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
port = server.server_port

with sync_playwright() as p, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
    context = p.chromium.launch_persistent_context(
        profile, channel="chromium", headless=True, viewport={"width": 1000, "height": 650},
        args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}"])
    worker = context.service_workers[0] if context.service_workers else \
        context.wait_for_event("serviceworker")
    ext_id = worker.url.split("/")[2]
    errors = []

    def open_page(path):
        page = context.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"http://localhost:{port}{path}")
        page.wait_for_timeout(300)
        return page

    def put(**settings):
        worker.evaluate("s => chrome.storage.local.set(s)", {f"site:localhost:{port}": settings})

    def command(name):
        worker.evaluate("""async name => {
            const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
            await forward(name, tab); }""", name)

    page = open_page("/player")
    expect(page, "untouched by default", [VIDEO, PAGE], [60, 200])

    put(brightness=200)
    expect(page, "brighten video only", [VIDEO, PAGE], [120, 200])
    put(brightness=50)
    expect(page, "dim video only", [VIDEO, PAGE], [30, 200])
    put(shadows=100)
    lifted = round(255 * (60 / 255) ** 0.45)
    expect(page, "lift shadows", [VIDEO, PAGE], [lifted, 200])
    put(warmth=100)
    expect(page, "warmth removes blue, keeps red", [(*VIDEO, 0), (*VIDEO, 2), (*PAGE, 2)], [60, 27, 200])
    put(auto=True)
    expect(page, "auto lifts a dark scene to its target", [VIDEO, PAGE], [80, 200])
    put(brightness=200, dim=80)
    expect(page, "dim everything else", [VIDEO, PAGE, (102, 102), (97, 97)], [120, 40, 120, 40])
    shot(page, "dim-around")
    put(brightness=200, dim=80, on=False)
    expect(page, "off restores everything", [VIDEO, PAGE], [60, 200])
    check("video style restored", page.evaluate("v.style.filter") == "")

    put()
    command("brighter")
    command("brighter")
    expect(page, "shortcut brightens twice", [VIDEO], [72])
    put()

    # Draw an area that covers half video, half page.
    command("select")
    page.mouse.move(600, 200)
    page.mouse.down()
    page.mouse.move(800, 300)
    page.mouse.move(850, 400)
    shot(page, "picking")
    page.mouse.up()
    page.mouse.move(20, 20)
    expect(page, "area brightens what is inside", [(700, 300), (800, 300), VIDEO, PAGE], [84, 255, 60, 200])
    shot(page, "area")
    page.mouse.move(614, 214)  # open the little control bar
    page.wait_for_timeout(100)
    shot(page, "area-controls")
    light = page.locator("input[type=range]").first
    light.fill("50")
    page.locator("input[type=range]").nth(1).fill("100")
    light.blur()
    page.mouse.move(20, 20)
    expect(page, "area dims, and its shadows slider works", [(700, 300), PAGE], [lifted / 2, 200])
    page.mouse.click(700, 300)
    put(dim=80)
    expect(page, "area and video both stay out of the dimming", [VIDEO, (800, 380), PAGE],
           [60, round(255 * (200 / 255) ** 0.45 / 2), 40])
    put()

    # Move it: grab the dot and drag 100px left.
    page.mouse.move(614, 214)
    page.mouse.down()
    page.mouse.move(560, 214)
    page.mouse.move(514, 214)
    page.mouse.up()
    page.mouse.move(20, 20)
    expect(page, "area can be moved", [(520, 350), (800, 300)], [lifted / 2, 200])

    page.evaluate("document.getElementById('player').requestFullscreen()")
    page.wait_for_function("document.fullscreenElement")
    expect(page, "windowed area stays out of fullscreen", [(560, 350)], [60])
    command("select")
    page.mouse.move(300, 200)
    page.mouse.down()
    page.mouse.move(500, 400)
    page.mouse.up()
    page.mouse.move(20, 600)
    expect(page, "area drawn in fullscreen works", [(400, 300), (700, 500)], [84, 60])
    page.evaluate("document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement")
    expect(page, "windowed area is back afterwards", [(560, 350), (300, 300)], [lifted / 2, 60])
    command("clear")
    expect(page, "areas removed", [(560, 350)], [60])

    page.evaluate("v.requestFullscreen()")
    page.wait_for_function("document.fullscreenElement")
    command("select")
    check("bare fullscreen video: explains instead of getting stuck",
          page.locator("#toast").inner_text().startswith("Leave fullscreen")
          and page.locator("#picker").count() == 0)
    page.evaluate("document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement")

    # Click a panel instead of drawing, then keep it across a reload.
    command("select")
    page.mouse.move(390, 290)
    page.mouse.move(*VIDEO)
    shot(page, "panel-hover")
    page.mouse.down()
    page.mouse.up()
    page.mouse.move(20, 20)
    expect(page, "clicking selects the whole panel", [(103, 300), (737, 457), (97, 300)], [84, 84, 200])
    page.mouse.move(114, 114)
    page.get_by_role("button", name="Keep").click()
    shot(page, "area-controls-keep")
    page.mouse.move(20, 20)
    page.reload()
    expect(page, "kept area returns after reload", [(103, 300), (97, 300)], [84, 200])
    command("clear")
    page.reload()
    page.wait_for_timeout(500)
    expect(page, "removed area stays gone", [(103, 300)], [60])

    command("select")
    page.keyboard.press("Escape")
    expect(page, "Esc cancels picking", [VIDEO, PAGE], [60, 200])

    # Popup, pointed at the test tab.
    tab_id = worker.evaluate("""async () =>
        (await chrome.tabs.query({active: true, lastFocusedWindow: true}))[0].id""")
    popup = context.new_page()
    popup.on("pageerror", lambda e: errors.append(str(e)))
    popup.add_init_script(f"chrome.tabs.query = async () => [{{id: {tab_id}}}]")
    popup.set_viewport_size({"width": 320, "height": 560})
    popup.goto(f"chrome-extension://{ext_id}/src/popup.html")
    popup.locator("#site", has_text="localhost").wait_for()
    popup.locator("[name=brightness]").fill("150")
    shot(popup, "popup")
    popup.locator("[data-preset=night]").click()
    check("preset is marked as active",
          popup.locator("[data-preset=night]").get_attribute("aria-pressed") == "true")
    shot(popup, "popup-night")
    page.bring_to_front()
    expect(page, "Night preset dims the page", [PAGE], [60])
    popup.bring_to_front()
    popup.locator("#reset").click()
    popup.locator("[name=brightness]").fill("150")
    page.bring_to_front()
    expect(page, "popup slider changes the video", [VIDEO, PAGE], [90, 200])
    popup.close()
    page.reload()
    page.wait_for_timeout(300)
    expect(page, "remembered after reload", [VIDEO], [90])
    page.close()

    put(brightness=200, dim=80)
    page = open_page("/player?shadow")
    expect(page, "video inside a closed web component", [VIDEO, PAGE], [120, 40])
    page.close()

    page = open_page("/embed")
    # The iframe's content starts at (55,25), so the video spans (155,125)-(795,485).
    expect(page, "embedded player from another site", [(400, 300), (850, 500), (980, 640), (157, 127), (151, 121)],
           [120, 40, 40, 120, 40])
    shot(page, "embed")
    page.close()

    put(border="custom", borderA="#ff0000", borderB="#ff0000", borderSize=10)
    page = open_page("/player")
    expect(page, "border sits around the video, not on it",
           [(95, 280, 1), (745, 280, 1), (400, 95, 1), (400, 465, 1), VIDEO, (103, 103), PAGE],
           [0, 0, 0, 0, 60, 60, 200])
    put(border="custom", borderA="#ff0000", borderB="#ff0000", borderSize=10, dim=80)
    expect(page, "border stays bright while the rest is dimmed", [(95, 280), VIDEO, PAGE], [255, 60, 40])
    shot(page, "border-custom")
    glow = pixels(page, (80, 280, 1), (80, 280, 0))
    check("border has a soft glow outside it", glow[0] < glow[1] - 15, f"green {glow[0]}, red {glow[1]}")
    put(border="off")
    expect(page, "border can be turned off", [(95, 280, 1)], [200])
    page.close()

    put(border="video", borderSize=12)
    page = open_page("/player?colors")
    for _ in range(100):
        left_r, left_b, right_r, right_b = pixels(page, (94, 280, 0), (94, 280, 2), (746, 280, 0), (746, 280, 2))
        if left_r > left_b + 100 and right_b > right_r + 100:
            break
    check("border takes its colours from the video", left_r > left_b + 100 and right_b > right_r + 100,
          f"left r{left_r} b{left_b}, right r{right_r} b{right_b}")
    shot(page, "border-video")
    page.close()

    put(border="gold", borderSize=10, dim=80)
    page = open_page("/player?header")
    # Scrolled by 90: the video spans y 10-370, with its top 46px under the header.
    expect(page, "sticky header is dimmed, not spotlit", [(400, 20), (400, 100), (900, 600)], [51, 60, 40])
    shot(page, "border-header")
    page.close()

    put(border="custom", borderA="#ff0000", borderB="#ff0000", borderSize=10)
    page = open_page("/player?round")
    expect(page, "border follows rounded corners", [(105, 105, 1), (102, 280, 1)], [0, 60])
    shot(page, "border-round")
    page.close()

    put(border="aurora", dim=50)
    page = open_page("/embed")
    expect(page, "border works on embedded players", [(400, 300), (980, 640)], [60, 100])
    check("border is drawn around the embedded video",
          len(set(pixels(page, (151, 300, 0), (151, 300, 1), (151, 300, 2)))) > 1)
    shot(page, "border-embed")
    page.close()

    check("no page errors", not errors, str(errors))
    context.close()

print(f"\n{sum(results)}/{len(results)} passed")
sys.exit(not all(results))
