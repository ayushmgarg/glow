<div align="center">

<img src="icons/128.png" width="72" alt="">

# Glow

**Brighten the video. Not your whole screen.**

<img src="docs/idea.svg" width="840" alt="Two laptops side by side. With the brightness keys the whole screen gets brighter. With Glow only the video does.">

</div>

You are watching something dark. You turn the brightness up, and now the white page, the chat and the taskbar are all shining in your face.

Glow is a Chrome/Edge extension that changes the light of **just the video**, or any part of the page you click.

<div align="center">
<img src="docs/demo.gif" width="800" alt="A dark film on a white page. Glow brightens only the film, then dims the page and draws a border in the film's colours, then dims only the chat panel.">
<br><sub>The real extension, recorded on a demo page.</sub>
</div>

## Get started

1. **Download** this repo (green **Code** button, then **Download ZIP**) and unzip it.
2. Open `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
3. Click **Load unpacked**, choose the folder, and reload your video tab.

Now click the Glow icon and move a slider.

## I want to...

| ...do this | Use this |
| --- | --- |
| see what is happening in a dark scene | **Lift shadows**, or **Auto-lift dark scenes** to let Glow decide |
| make the video brighter or darker | **Brightness**, or <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>.</kbd> and <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>,</kbd> |
| stop the page around it from glaring | **Dim the rest**, or the **Focus** preset |
| watch late at night | the **Night** preset, or **Warmth** for less blue light |
| dim only the live chat | **Select an area**, then click the chat (<kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>S</kbd>) |
| put a glowing frame around the video | **Border**: live colours from the video, five themes, or your own two colours |
| make the video *really* brighter, whites included | **Real brightness**, with the Windows helper below |
| turn it all off here | the switch, or <kbd>Alt</kbd> <kbd>Shift</kbd> <kbd>G</kbd> |

Settings are remembered per site. Change the shortcuts at `chrome://extensions/shortcuts`.

<details>
<summary><b>Working with selected areas</b></summary>
<br>

- Hover over the small dot in the corner for its sliders. Drag the dot to move the area.
- Drag the square in the opposite corner to resize it.
- **Keep** brings the area back on every visit to that site.
- An area made in fullscreen only shows in fullscreen, and the other way round.
- Areas stay put on the screen when the page scrolls.

</details>

## Real brightness (Windows, optional)

A laptop has one backlight for the whole screen, so no extension can make white any brighter than it already is. The helper gets around that with a trick:

```mermaid
flowchart LR
    A["You move<br>Real brightness"] --> B["Helper raises<br>the backlight"]
    A --> C["Helper darkens everything<br>except the video"]
    B --> D["Video: brighter"]
    C --> E["Everything else:<br>looks the same"]
```

1. Double-click `helper\build.cmd` once. It uses the C# compiler that is already part of Windows.
2. Double-click `helper\GlowHelper.exe`. An icon appears near the clock.
3. Move **Real brightness** in Glow. The bright area follows the video when you scroll, resize or move the window.

It also works without the browser, for example with VLC: press <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>G</kbd>, then click a window or drag a box. Press it again to turn it off.

> [!NOTE]
> **It does not change Windows.** No installer, no registry entry, no admin prompt, no start with Windows. It only moves the screen brightness, the same setting as your brightness keys, and puts it back when you switch tabs, minimise, close the browser or quit.

<details>
<summary><b>How it works, and how to remove it</b></summary>
<br>

The helper listens on port 47615 and refuses anything that does not come from this computer and from the Glow extension. Glow sends it the video's position in the page. The helper finds the browser's page area on screen and lines the two up, so display scaling and browser zoom are taken care of.

While the screen is raised it keeps one small file, `restore-brightness.txt`, next to itself. If it is ever killed, starting it again restores your brightness.

To remove it, quit it from its icon and delete the folder.

</details>

## Good to know

- **Netflix, Prime Video and other protected video:** brightness, shadows, dimming and real brightness work without reading the video. Auto-lift and "Colours from the video" have to read it, which browsers do not allow there, so the border uses a theme instead. Glow tells you when that happens.
- The border is drawn around the video, so there is no room for it in fullscreen.
- Real brightness is for a laptop's own screen. With the laptop already at 100% there is nothing left to raise.
- If a site makes the bare video or an embedded player fullscreen, areas cannot be drawn until you leave fullscreen.

**Privacy:** nothing leaves your computer. Besides running on pages, the extension asks for one permission, `storage`, to remember your settings.

<details>
<summary><b>For developers</b></summary>
<br>

There is no build step for the extension. After a change, click the reload arrow on the Glow card in `chrome://extensions`, then reload the tab.

```
pip install playwright pillow
playwright install chromium
python test/test_glow.py
python test/test_helper.py
```

Both tests compare real pixels. `test_helper.py` is Windows only. It opens a browser window and changes your screen brightness for about a minute, so leave the mouse and keyboard alone while it runs.

`python docs/make_demo.py` records the demo above again.

</details>
