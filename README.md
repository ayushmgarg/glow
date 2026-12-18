# Glow

Brighten **only the video**, not your whole screen.

Glow is a Chrome/Edge extension that changes the light of just the video, or any part of the page you pick. An optional Windows helper goes further and makes the video *really* brighter, by raising the laptop's backlight and darkening everything else to cancel it out.

## Install the extension

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose this folder.
4. Reload any tab that was already open.

After changing the code, click the reload arrow on the Glow card, then reload the tab.

## What it does

| Control | Effect |
| --- | --- |
| Brightness | 20% to 300%, on the video only |
| Lift shadows | Opens up dark scenes without washing out bright parts |
| Auto-lift dark scenes | Does that by itself, only when a scene is dark |
| Contrast, Warmth | Warmth removes blue light for late-night watching |
| Dim the rest | Darkens everything around the video |
| Real brightness | Raises the laptop's own light for the video only (needs the helper) |
| Border | A glowing gradient around the video: colours taken live from the picture, five themes, or your own two colours |
| Dark scene / Night / Focus | One-click presets |
| Select an area | Click a panel (such as live chat) or drag a box, then brighten or dim it |

Settings are remembered per site.

An area shows a small dot in its corner. Hover over the dot for sliders, drag it to move the area, and drag the square in the opposite corner to resize it. **Keep** brings the area back on every visit to that site. An area made in fullscreen only shows in fullscreen, and the other way round. Areas stay put on the screen when the page scrolls.

| Shortcut | Action |
| --- | --- |
| `Alt+Shift+.` | Brighter |
| `Alt+Shift+,` | Dimmer |
| `Alt+Shift+S` | Select an area |
| `Alt+Shift+G` | Glow on or off for this site |

Change them at `chrome://extensions/shortcuts`.

## The Windows helper (optional)

A laptop has one backlight for the whole screen, so no extension can push white past the current brightness. The helper raises the backlight and lays a click-through dark layer over everything except the video. The video gets brighter and the rest looks the same as before.

1. Double-click `helper\build.cmd` once. It uses the C# compiler that is already part of Windows.
2. Double-click `helper\GlowHelper.exe`. An icon appears near the clock.
3. Move **Real brightness** in Glow. The bright area follows the video when you scroll, resize or move the window.

It also works without the browser, for example with VLC: press `Ctrl+Alt+G`, then click a window or drag a box. Press it again to turn it off.

**It does not change Windows.** There is no installer, no registry entry, no admin prompt and no start with Windows. It changes the screen brightness, the same setting as your brightness keys, and puts it back when you switch tabs, minimise, close the browser or quit. While the screen is raised it keeps one small file, `restore-brightness.txt`, next to itself, so that if it is ever killed, starting it again restores your brightness. To remove it, quit it and delete the folder.

### How the two talk

The helper listens on port 47615 and refuses anything that does not come from this computer and from the Glow extension. Glow sends it the video's position in the page. The helper finds the browser's page area on screen and lines the two up, so display scaling and browser zoom are taken care of.

## Limits

- **Protected video** (Netflix, Prime Video and similar): the picture controls, dimming and real brightness do not need to read the video. Auto-lift and "Colours from the video" do, and browsers do not allow it, so the border uses a theme there instead. The popup says so when that happens.
- The border is drawn around the video, so there is no room for it in fullscreen.
- Real brightness works on a laptop's own screen. External monitors can only be darkened around the video. With the laptop already at 100% there is nothing left to raise.
- If a site makes the bare video or an embedded player fullscreen, areas cannot be drawn until you leave fullscreen.

## Test

```
pip install playwright pillow
playwright install chromium
python test/test_glow.py
python test/test_helper.py
```

Both compare real pixels. `test_helper.py` is Windows only, opens a browser window, and changes your screen brightness for a few seconds.

## Privacy

Nothing leaves your computer. The extension asks for one permission besides running on pages: `storage`, for your settings.
