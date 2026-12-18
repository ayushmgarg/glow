"""Records docs/demo.gif: the real extension running on a page drawn just for this.

Run:  python docs/make_demo.py
Needs: pip install playwright pillow && playwright install chromium
"""
import http.server
import io
import tempfile
import threading
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
W, H, CAPTION = 800, 450, 46
FPS = 12

PAGE = """<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box}body{margin:0;background:#f3f1ec;color:#25231f;font:13px/1.45 'Segoe UI',system-ui,sans-serif;overflow:hidden}
header{height:40px;padding:0 24px;display:flex;align-items:center;justify-content:space-between;background:#fff;border-bottom:1px solid #dedad1}
header b{font-size:15px}header i{width:210px;height:22px;border-radius:11px;background:#eceae4}
video{position:absolute;left:24px;top:60px;width:528px;height:297px;border-radius:10px;background:#000}
h1{position:absolute;left:24px;top:372px;margin:0;font-size:17px}p{position:absolute;left:24px;top:398px;margin:0;color:#716c62}
#chat{position:absolute;left:576px;top:60px;width:200px;height:360px;padding:12px 14px;background:#fff;border:1px solid #dedad1;border-radius:10px}
#chat b{display:block;margin-bottom:8px}#chat div{margin:0 0 9px;color:#4a463e}#chat span{font-weight:600;color:#8a5a00}
</style><header><b>Night Train</b><i></i></header><video id=v muted></video>
<h1>The last train over the pass</h1><p>A short film</p>
<section id=chat><b>Live chat</b>
<div><span>mira</span> it is so dark in here</div><div><span>theo</span> I can only see the moon</div>
<div><span>ana</span> wait there is a train?</div><div><span>joon</span> turning my screen up</div>
<div><span>mira</span> my eyes</div><div><span>theo</span> there has to be a better way</div>
<div><span>ana</span> here it comes again</div><div><span>joon</span> love this part</div></section><script>
const c=document.createElement('canvas');c.width=1056;c.height=594;const g=c.getContext('2d');
const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t),css=a=>`rgb(${a.map(Math.round)})`;
window.draw=t=>{                       // t is in seconds
  const k=(1-Math.cos(t*.55))/2;       // the sky drifts from blue night to a red dusk
  const sky=g.createLinearGradient(0,0,0,430);
  sky.addColorStop(0,css(mix([8,14,46],[44,10,52],k)));sky.addColorStop(1,css(mix([20,62,86],[128,44,32],k)));
  g.fillStyle=sky;g.fillRect(0,0,1056,594);
  for(let i=0;i<70;i++){g.globalAlpha=.25+.25*Math.sin(t*2+i);g.fillStyle='#cfd8ff';g.fillRect((i*197)%1056,(i*83)%260,2,2)}
  g.globalAlpha=1;g.fillStyle='#8d8a78';g.beginPath();g.arc(800,120,38,0,7);g.fill();
  const hills=(base,amp,len,color,shift)=>{g.fillStyle=color;g.beginPath();g.moveTo(0,594);
    for(let x=0;x<=1056;x+=12)g.lineTo(x,base+amp*Math.sin((x+shift)/len)+amp*.5*Math.sin((x+shift)/(len*.37)));
    g.lineTo(1056,594);g.fill()};
  hills(330,46,150,css(mix([13,30,52],[52,20,40],k)),t*6);
  hills(410,30,110,css(mix([9,22,30],[34,14,24],k)),t*16);
  g.fillStyle='#0c0d10';g.fillRect(0,470,1056,8);
  for(let x=-((t*60)%88);x<1056;x+=88)g.fillRect(x,478,9,60);
  const x0=((t*150)%1900)-640;         // the train
  for(let n=0;n<5;n++){const x=x0+n*124;g.fillStyle='#191b22';g.fillRect(x,424,118,44);
    g.fillStyle='#b98a3a';for(let w=0;w<4;w++)g.fillRect(x+12+w*26,434,16,13)}
  const beam=g.createLinearGradient(x0+620,0,x0+900,0);beam.addColorStop(0,'rgba(190,160,90,.5)');beam.addColorStop(1,'rgba(190,160,90,0)');
  g.fillStyle=beam;g.beginPath();g.moveTo(x0+616,442);g.lineTo(x0+900,400);g.lineTo(x0+900,480);g.lineTo(x0+616,456);g.fill();
  g.fillStyle='#08090b';g.fillRect(0,536,1056,58)};
draw(0);const s=c.captureStream(0);v.srcObject=s;v.play();
window.show=async t=>{draw(t);s.getVideoTracks()[0].requestFrame();
  await new Promise(r=>v.requestVideoFrameCallback?v.requestVideoFrameCallback(r):setTimeout(r,60))};</script>"""


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(PAGE.encode())

    def log_message(self, *args):
        pass


def font(size, name="segoeuib.ttf"):
    try:
        return ImageFont.truetype(name, size)
    except OSError:
        return ImageFont.load_default(size)


def captioned(shot, text, accent):
    frame = Image.new("RGB", (W, H + CAPTION), "#1d1c1a")
    frame.paste(shot, (0, 0))
    draw = ImageDraw.Draw(frame)
    draw.ellipse((24, H + 18, 34, H + 28), fill=accent)
    draw.text((46, H + CAPTION / 2), text, font=font(18), fill="#f4f1ea", anchor="lm")
    return frame


def ease(i, n):
    t = min(1, i / n)
    return t * t * (3 - 2 * t)


frames = []
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
site = f"site:localhost:{server.server_port}"

with sync_playwright() as p, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
    context = p.chromium.launch_persistent_context(
        profile, channel="chromium", headless=True, viewport={"width": W, "height": H},
        args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}"])
    worker = context.service_workers[0] if context.service_workers else \
        context.wait_for_event("serviceworker")
    page = context.new_page()
    page.goto(f"http://localhost:{server.server_port}/")
    page.wait_for_function("v.readyState >= 2 || (draw(0), v.srcObject.getVideoTracks()[0].requestFrame(), false)")
    clock = 4.0

    def put(**settings):
        worker.evaluate("s => chrome.storage.local.set(s)", {site: settings})

    def record(seconds, caption, accent="#ffc94d", step=None):
        global clock
        count = round(seconds * FPS)
        for i in range(count):
            if step:
                step(i, count)
            clock += 1 / FPS
            page.evaluate("t => show(t)", clock)
            shot = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
            frames.append(captioned(shot, caption, accent))

    record(1.8, "A dark scene. You can barely see the train.", "#716c62")

    lift = lambda i, n: put(shadows=round(70 * ease(i, 12)), brightness=100 + round(25 * ease(i, 12)))
    record(2.6, "Brighten only the video. The page stays the same.", step=lift)

    def surround(i, n):
        put(shadows=70, brightness=125, border="video", borderSize=8, dim=round(60 * ease(i, 12)))
    record(3.6, "Dim the rest, with a border coloured by the video.", step=surround)

    put(shadows=70, brightness=125, border="video", borderSize=8)
    worker.evaluate("""async () => { const [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
        await forward('select', tab); }""")
    page.mouse.move(670, 235)
    page.mouse.move(676, 240)
    record(1.2, "Or click any panel, like the chat...")
    page.mouse.down()
    page.mouse.up()
    page.mouse.move(592, 76)
    page.wait_for_timeout(150)
    light = page.locator("input[type=range]").first

    def darken(i, n):
        light.fill(str(5 * round((140 - 100 * ease(i, 14)) / 5)))
    record(2.4, "...and dim just that.", step=darken)
    context.close()
server.shutdown()

# The colours change too much over time for one shared palette, so each frame has its own.
small = [f.quantize(256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE) for f in frames]
out = ROOT / "docs" / "demo.gif"
small[0].save(out, save_all=True, append_images=small[1:], duration=round(1000 / FPS), loop=0, optimize=True)
print(f"{out.name}: {len(frames)} frames, {out.stat().st_size / 1e6:.1f} MB")
