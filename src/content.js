(() => {
  const isTop = window === window.top;
  const site = siteName();
  const regions = [];
  let settings = { ...GLOW_DEFAULTS };
  let ui = null;

  // An embedded player follows the settings of the page it is embedded in.
  function siteName() {
    if (isTop) return location.host || 'file';
    try {
      return new URL([...location.ancestorOrigins].at(-1)).host || 'file';
    } catch {
      return 'file';
    }
  }

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  function svgEl(tag, attributes = {}) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  }

  // ---------- Filters ----------

  // CSS has no gamma or per-colour filter, so "shadows" and "warmth" share a tiny
  // SVG one. It has to live in the same document or shadow root as its user.
  function setLift(root, id, { shadows = 0, warmth = 0 } = {}) {
    let svg = root.getElementById(`${id}-svg`);
    if (!shadows && !warmth) {
      svg?.remove();
      return;
    }
    if (!svg) {
      svg = svgEl('svg', { id: `${id}-svg`, 'aria-hidden': 'true' });
      svg.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none';
      const filter = svgEl('filter', { id, 'color-interpolation-filters': 'sRGB' });
      const transfer = svgEl('feComponentTransfer');
      for (const channel of ['R', 'G', 'B']) {
        transfer.append(svgEl(`feFunc${channel}`, { type: 'gamma' }));
      }
      filter.append(transfer);
      svg.append(filter);
      (root.body || root).append(svg);
    }
    const exponent = String(1 - 0.55 * (shadows / 100));
    const loss = { feFuncR: 0, feFuncG: 0.2, feFuncB: 0.55 };
    for (const fn of svg.querySelectorAll('feFuncR, feFuncG, feFuncB')) {
      const amplitude = String(1 - loss[fn.localName] * (warmth / 100));
      if (fn.getAttribute('exponent') !== exponent) fn.setAttribute('exponent', exponent);
      if (fn.getAttribute('amplitude') !== amplitude) fn.setAttribute('amplitude', amplitude);
    }
  }

  function filterCss({ brightness, shadows = 0, contrast = 100, warmth = 0 }, liftId) {
    const parts = [];
    if (shadows || warmth) parts.push(`url("#${liftId}")`);
    if (brightness !== 100) parts.push(`brightness(${brightness / 100})`);
    if (contrast !== 100) parts.push(`contrast(${contrast / 100})`);
    return parts.join(' ');
  }

  // ---------- Videos ----------

  const LIFT_ID = 'glow-lift';
  const originals = new Map(); // video -> its own inline filter, to put back later
  let videos = [];

  function findVideos(root, found = []) {
    found.push(...root.querySelectorAll('video'));
    // Some players hide their <video> inside a web component.
    for (const node of root.querySelectorAll('*')) {
      if (!node.localName.includes('-') || !(node instanceof HTMLElement)) continue;
      const shadow = chrome.dom.openOrClosedShadowRoot(node);
      if (shadow) findVideos(shadow, found);
    }
    return found;
  }

  function restore(video) {
    const [value, priority] = originals.get(video);
    video.style.setProperty('filter', value, priority);
    originals.delete(video);
  }

  // What to show right now: the saved settings plus whatever auto adds.
  const currentLook = () => ({
    ...settings,
    shadows: settings.auto ? Math.max(settings.shadows, autoShadows) : settings.shadows,
  });

  function applyToVideos() {
    const look = currentLook();
    const css = settings.on ? filterCss(look, LIFT_ID) : '';
    const needVideos = css || (settings.on && (settings.dim || settings.auto || settings.boost || settings.border !== 'off'));
    videos = needVideos ? findVideos(document) : [];
    for (const video of videos) video.glowRadius = undefined;

    const roots = new Set([document]);
    for (const video of [...originals.keys()]) {
      roots.add(video.getRootNode());
      if (!css || !video.isConnected) restore(video);
    }
    for (const video of videos) roots.add(video.getRootNode());
    for (const root of roots) {
      if (root.getElementById) setLift(root, LIFT_ID, css ? look : {});
    }
    if (!css) return;
    for (const video of videos) {
      const isNew = !originals.has(video);
      if (isNew) {
        originals.set(video, [
          video.style.getPropertyValue('filter'),
          video.style.getPropertyPriority('filter'),
        ]);
      }
      // The browser normalises the value, so compare with what we last wrote.
      if (isNew || video.style.filter !== video.glowFilter || video.glowSource !== css) {
        video.style.setProperty('filter', css, 'important');
        video.glowFilter = video.style.filter;
        video.glowSource = css;
      }
    }
  }

  // ---------- Reading the picture (auto-lift and border colours) ----------

  const AUTO_TARGET = 80; // average light level (0-255) a dark scene is lifted to
  let autoShadows = 0;
  let palette = null; // 8 colours around the edge of the picture, clockwise from the top
  let watchTimer = 0;
  let unreadable = false;
  let sampler = null;

  function readPicture(video) {
    sampler ??= Object.assign(document.createElement('canvas'), { width: 32, height: 18 })
      .getContext('2d', { willReadFrequently: true });
    sampler.drawImage(video, 0, 0, 32, 18);
    return sampler.getImageData(0, 0, 32, 18).data;
  }

  const lightOf = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

  // Average light of the picture, ignoring black bars. null = nothing to go on.
  function sceneLight(data) {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const light = lightOf(data[i], data[i + 1], data[i + 2]);
      if (light <= 10) continue;
      sum += light;
      count++;
    }
    return count >= 30 ? sum / count : null;
  }

  function adjustShadows(light) {
    if (light === null) return;
    const exponent = Math.log(AUTO_TARGET / 255) / Math.log(light / 255);
    const wanted = Math.min(80, Math.max(0, (1 - exponent) / 0.55 * 100));
    // Ease towards it, and ignore tiny changes, so the picture never flickers.
    if (Math.abs(wanted - autoShadows) < 2) return;
    autoShadows += (wanted - autoShadows) * 0.35;
    if (wanted === 0 && autoShadows < 2) autoShadows = 0;
    applyToVideos();
  }

  // One colour per eighth of the picture, favouring colourful pixels over grey ones.
  function sceneColors(data) {
    const zones = Array.from({ length: 8 }, () => [0, 0, 0, 0]);
    for (let y = 0; y < 18; y++) {
      for (let x = 0; x < 32; x++) {
        const dx = (x - 15.5) / 16;
        const dy = (y - 8.5) / 9;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 0.4) continue;
        const i = (y * 32 + x) * 4;
        const rgb = [data[i], data[i + 1], data[i + 2]];
        if (lightOf(...rgb) <= 10) continue; // black bars
        const weight = Math.max(...rgb) - Math.min(...rgb) + 8;
        const turn = Math.atan2(dx, -dy) / (2 * Math.PI) + 1;
        const zone = zones[Math.round(turn * 8) % 8];
        rgb.forEach((value, c) => { zone[c] += value * weight; });
        zone[3] += weight;
      }
    }
    const seen = zones.filter((zone) => zone[3]);
    if (!seen.length) return null;
    return zones.map((zone, i) => {
      // An all-black corner borrows the nearest colour clockwise.
      let source = zone;
      for (let step = 1; !source[3]; step++) source = zones[(i + step) % 8];
      return vivid(source.slice(0, 3).map((value) => value / source[3]));
    });
  }

  // Averaging makes colours muddy, so stretch them back out and make them bright.
  function vivid(rgb) {
    const middle = (Math.max(...rgb) + Math.min(...rgb)) / 2;
    const stretched = rgb.map((value) => Math.max(0, middle + (value - middle) * 1.6));
    const top = Math.max(...stretched, 1);
    return stretched.map((value) => Math.min(255, value * (225 / top)));
  }

  function blendPalette(next) {
    if (!next) return;
    palette = palette
      ? palette.map((rgb, i) => rgb.map((value, c) => value + (next[i][c] - value) * 0.3))
      : next;
  }

  const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

  function mainVideo() {
    return videos
      .filter((v) => v.readyState >= 2 && v.videoWidth && v.clientWidth)
      .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  }

  function watch() {
    const video = mainVideo();
    if (!video || document.hidden) return;
    let data = null;
    try {
      data = readPicture(video);
      // Protected video may read back as pure black instead of raising an error.
      unreadable = Boolean(video.mediaKeys) && data.every((value, i) => i % 4 === 3 || value === 0);
    } catch {
      unreadable = true;
      sampler = null; // a canvas stays unreadable once such a video touched it
    }
    if (unreadable) {
      palette = null;
      if (autoShadows) {
        autoShadows = 0;
        applyToVideos();
      }
      return;
    }
    if (settings.auto) adjustShadows(sceneLight(data));
    if (settings.border === 'video') blendPalette(sceneColors(data));
  }

  // Scanning runs only while something is switched on, so idle pages cost nothing.
  let scanTimer = 0;
  function refresh() {
    const watching = settings.on && (settings.auto || settings.border === 'video');
    if (watching && !watchTimer) watchTimer = setInterval(watch, 250);
    if (!watching && watchTimer) {
      clearInterval(watchTimer);
      watchTimer = 0;
      unreadable = false;
    }
    if (!settings.on || !settings.auto) autoShadows = 0;
    if (!settings.on || settings.border !== 'video') palette = null;
    applyToVideos();
    const around = settings.dim > 0 || settings.boost > 0 || settings.border !== 'off';
    const active = settings.on
      && (settings.auto || around || filterCss(settings, LIFT_ID) !== '');
    if (active && !scanTimer) scanTimer = setInterval(scan, 1000);
    if (!active && scanTimer) {
      clearInterval(scanTimer);
      scanTimer = 0;
    }
    trackSpots();
    if (ui) ui.layers.classList.toggle('off', !settings.on);
  }
  function scan() {
    if (chrome.runtime?.id) {
      applyToVideos();
      return;
    }
    // Glow was updated or removed while this page stayed open: clean up after ourselves.
    settings = { ...settings, on: false };
    refresh();
  }
  document.addEventListener('play', () => scanTimer && applyToVideos(), true);

  // ---------- Around the video: dimming, border, real brightness ----------
  // Only the top frame draws. Frames below it report where their videos are, and
  // each parent adds the position of the iframe on the way up.
  //
  // A spot is { x, y, w, h, r (corner radius), top, video, colors, unreadable }. `top`
  // is where it becomes visible, which is lower than y while a page header covers it.

  const frameSpots = new Map(); // iframe element -> spots relative to that iframe
  let tracking = 0;
  let lastSpots = '';
  let helperActive = false;

  // Players often round their corners on an outer wrapper instead of on the video.
  function cornerRadius(video, rect) {
    let radius = 0;
    let node = video;
    for (let i = 0; i < 14 && node instanceof HTMLElement; i++) {
      const r = node.getBoundingClientRect();
      if (Math.abs(r.width - rect.width) <= 2 && Math.abs(r.height - rect.height) <= 2) {
        radius = Math.max(radius, parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0);
      }
      node = node.parentElement ?? node.getRootNode().host;
    }
    return radius;
  }

  // Notes how much of a spot has scrolled under a sticky page header.
  function belowHeader(node, spot) {
    if (spot.y > 150 || spot.y + spot.h < 0) return spot;
    let owner = node;
    while (owner.getRootNode() instanceof ShadowRoot) owner = owner.getRootNode().host;
    const y = Math.max(0, spot.y) + 1;
    let cover = document.elementFromPoint(spot.x + spot.w / 2, y);
    for (; cover && !cover.contains(owner); cover = cover.parentElement) {
      if (!/fixed|sticky/.test(getComputedStyle(cover).position)) continue;
      const { bottom } = cover.getBoundingClientRect();
      if (bottom > y && bottom < spot.y + spot.h) {
        return { ...spot, top: bottom };
      }
    }
    return spot;
  }

  function currentSpots() {
    const spots = [];
    const main = mainVideo();
    for (const video of videos) {
      const r = video.getBoundingClientRect();
      if (r.width < 200 || r.height < 110) continue;
      video.glowRadius ??= cornerRadius(video, r);
      spots.push(belowHeader(video, {
        x: r.left, y: r.top, w: r.width, h: r.height, top: r.top, r: video.glowRadius, video: true,
        colors: video === main && palette ? palette.map(toHex) : null,
        unreadable: video === main && unreadable,
      }));
    }
    for (const [frame, inner] of frameSpots) {
      if (!frame.isConnected) {
        frameSpots.delete(frame);
        continue;
      }
      const f = frame.getBoundingClientRect();
      const left = f.left + frame.clientLeft;
      const top = f.top + frame.clientTop;
      for (const spot of inner) {
        const x1 = Math.max(0, spot.x);
        const y1 = Math.max(0, spot.top);
        const x2 = Math.min(frame.clientWidth, spot.x + spot.w);
        const y2 = Math.min(frame.clientHeight, spot.y + spot.h);
        if (x2 <= x1 || y2 <= y1) continue;
        spots.push(belowHeader(frame, {
          ...spot, x: left + x1, y: top + y1, top: top + y1, w: x2 - x1, h: y2 - y1,
        }));
      }
    }
    for (const { x, y, w, h } of regions.filter(isShown)) spots.push({ x, y, w, h, top: y, r: 0 });
    return spots.filter(({ x, y, w, h }) =>
      x < innerWidth && y < innerHeight && x + w > 0 && y + h > 0);
  }

  function trackSpots() {
    const wanted = settings.on
      && (settings.dim > 0 || settings.boost > 0 || settings.border !== 'off');
    if (wanted) {
      lastSpots = '';
      if (!tracking) tracking = requestAnimationFrame(tick);
    } else if (tracking) {
      cancelAnimationFrame(tracking);
      tracking = 0;
      publishSpots([]);
    }
  }

  function tick(now) {
    const spots = currentSpots();
    // Frames repeat themselves in case the parent loaded late, and the helper wants
    // a regular sign that this page is still here.
    const beat = Math.floor(now / (isTop ? 4000 : 1000));
    const state = JSON.stringify([spots, innerWidth, innerHeight, devicePixelRatio, beat]);
    if (state !== lastSpots) {
      lastSpots = state;
      publishSpots(spots);
    }
    tracking = requestAnimationFrame(tick);
  }

  function publishSpots(spots) {
    if (!isTop) {
      window.parent.postMessage({ glowSpots: spots }, '*');
      return;
    }
    const main = spots.filter((spot) => spot.video).sort((a, b) => b.w * b.h - a.w * a.h)[0];
    drawDim(helperActive ? [] : spots);
    drawBorder(main);
    askHelper(spots, main);
  }

  window.addEventListener('message', (event) => {
    const spots = event.data?.glowSpots;
    if (!Array.isArray(spots)) return;
    const frame = [...document.querySelectorAll('iframe')]
      .find((f) => f.contentWindow === event.source);
    if (!frame) return;
    const valid = spots.slice(0, 20)
      .filter((s) => s && [s.x, s.y, s.w, s.h, s.r, s.top].every(Number.isFinite))
      .map(({ x, y, w, h, r, top, video, colors, unreadable: blocked }) => ({
        x, y, w, h, r, top, video: Boolean(video), unreadable: Boolean(blocked),
        colors: Array.isArray(colors) && colors.length === 8
          && colors.every((c) => /^#[0-9a-f]{6}$/.test(c)) ? colors : null,
      }));
    if (valid.length) frameSpots.set(frame, valid);
    else frameSpots.delete(frame);
  });

  function drawDim(spots) {
    // With nothing to spotlight, darkening the whole page would be useless.
    if (!spots.length || !settings.dim) {
      if (ui) ui.dim.style.display = 'none';
      return;
    }
    const { dim } = getUi();
    const full = { x: 0, y: 0, width: innerWidth, height: innerHeight };
    const mask = svgEl('mask', { id: 'holes', maskUnits: 'userSpaceOnUse', ...full });
    mask.append(svgEl('rect', { ...full, fill: '#fff' }));
    for (const { x, y, w, h, r, top } of spots) {
      mask.append(svgEl('rect', { x, y, width: w, height: h, rx: r, fill: '#000' }));
      if (top > y) mask.append(svgEl('rect', { x, y, width: w, height: top - y, fill: '#fff' }));
    }
    dim.replaceChildren(mask, svgEl('rect', {
      ...full, fill: '#000', 'fill-opacity': settings.dim / 100, mask: 'url(#holes)',
    }));
    dim.style.display = 'block';
  }

  function borderColors(main) {
    if (settings.border === 'custom') return [settings.borderA, settings.borderB];
    // Until the picture has been read, or if it cannot be, use a theme.
    return main.colors ?? GLOW_THEMES[settings.border] ?? GLOW_THEMES.aurora;
  }

  function drawBorder(main) {
    if (!main || !settings.on || settings.border === 'off') {
      if (ui) ui.border.style.display = 'none';
      return;
    }
    const { border } = getUi();
    const { x, y, w, h, r, top } = main;
    const size = settings.borderSize;
    const colors = borderColors(main);
    const style = {
      left: `${x - size}px`, top: `${y - size}px`,
      width: `${w + 2 * size}px`, height: `${h + 2 * size}px`,
      borderWidth: `${size}px`, borderRadius: `${r + size}px`,
      backgroundImage: `conic-gradient(${[...colors, colors[0]].join(', ')})`,
    };
    for (const ring of border.querySelectorAll('.ring')) Object.assign(ring.style, style);
    border.firstChild.style.filter = `blur(${size * 1.5}px)`;
    // Everything except the video itself, so the soft glow never tints the picture,
    // and nothing above it while its top is hidden under a page header.
    const [right, bottom] = [x + w, y + h];
    const c = Math.min(r, w / 2, h / 2);
    const corner = (px, py) => `A${c} ${c} 0 0 1 ${px} ${py}`;
    const covered = top > y;
    const upper = covered
      ? [`M${x} ${top}H${right}`, `V${top}Z`]
      : [`M${x + c} ${y}H${right - c}${corner(right, y + c)}`, `V${y + c}${corner(x + c, y)}Z`];
    border.style.clipPath = `path(evenodd, "M0 ${covered ? top : 0}H${innerWidth}V${innerHeight}H0Z`
      + `${upper[0]}V${bottom - c}${corner(right - c, bottom)}`
      + `H${x + c}${corner(x, bottom - c)}${upper[1]}")`;
    border.style.display = 'block';
  }

  // ---------- Windows helper ----------

  let asking = false;
  function tellBackground(request) {
    try {
      chrome.runtime.sendMessage({ glowReal: request }).catch(() => {});
    } catch {
      // Glow was reloaded. scan() cleans up.
    }
  }

  function askHelper(spots, main) {
    if (!settings.on || !settings.boost || !spots.length || document.hidden) {
      if (asking) tellBackground(null);
      asking = false;
      helperActive = false;
      return;
    }
    asking = true;
    tellBackground({
      boost: settings.boost,
      dim: settings.dim,
      view: [innerWidth * devicePixelRatio, innerHeight * devicePixelRatio],
      rects: spots.map((spot) => {
        // Keep the border bright as well.
        const grow = spot === main && settings.border !== 'off' ? settings.borderSize : 0;
        const from = spot.top > spot.y ? spot.top : spot.y - grow;
        return [
          spot.x - grow, from, spot.w + 2 * grow, spot.y + spot.h + grow - from, spot.r && spot.r + grow,
        ].map((n) => n * devicePixelRatio);
      }),
    });
  }

  if (isTop) {
    document.addEventListener('visibilitychange', () => {
      lastSpots = '';
      if (document.hidden && asking) askHelper([]);
    });
    window.addEventListener('pagehide', () => asking && askHelper([]));
  }

  // ---------- On-page UI (top frame only, created on first use) ----------

  const CSS = `
    * { box-sizing: border-box; }
    #layers.off { display: none; }
    #dim { position: fixed; inset: 0; width: 100%; height: 100%; display: none; pointer-events: none; }
    #border { position: fixed; inset: 0; display: none; pointer-events: none; }
    .ring { position: fixed; border: solid transparent; background: border-box no-repeat;
      mask: linear-gradient(#000 0 0) padding-box exclude, linear-gradient(#000 0 0) border-box; }
    .halo { opacity: .75; }
    .region { position: fixed; pointer-events: none; outline: 2px solid transparent; outline-offset: -1px; }
    .region.active { outline-color: #ffc94d; }
    .bar, .grip, #toast, #hint {
      font: 500 12px/1 system-ui, sans-serif; color: #f4f1ea; background: #1d1c1a;
      border: 1px solid #4a4742;
    }
    .bar { position: fixed; display: flex; align-items: center; gap: 10px; height: 34px;
      padding: 0 8px; border-radius: 8px; cursor: move; pointer-events: auto;
      user-select: none; touch-action: none; transform: translateX(var(--shift)); }
    .bar:not(:hover, :focus-within, .held) { width: 20px; height: 20px; padding: 0;
      border-radius: 50%; opacity: .45; transform: none; }
    .bar:not(:hover, :focus-within, .held) > * { display: none; }
    .bar label { display: flex; align-items: center; gap: 6px; }
    .bar input { width: 84px; margin: 0; accent-color: #ffc94d; cursor: pointer; }
    .bar output { width: 34px; text-align: right; font-variant-numeric: tabular-nums; }
    .bar[hidden], .grip[hidden], .region[hidden] { display: none; }
    .bar button { all: unset; min-width: 22px; height: 22px; text-align: center; font-size: 16px;
      line-height: 22px; border-radius: 5px; cursor: pointer; }
    .bar button:hover { background: #3a3733; }
    .bar .keep { font-size: 12px; padding: 0 6px; }
    .bar .keep[aria-pressed=true] { background: #ffc94d; color: #1d1c1a; }
    .bar button:focus-visible { outline: 2px solid #ffc94d; }
    .grip { position: fixed; width: 14px; height: 14px; border-radius: 3px; opacity: .45;
      cursor: nwse-resize; pointer-events: auto; touch-action: none; }
    .grip:hover { opacity: 1; }
    #picker { position: fixed; inset: 0; background: rgb(0 0 0 / .35); cursor: crosshair;
      pointer-events: auto; touch-action: none; }
    #box { position: fixed; border: 2px solid #ffc94d; background: rgb(255 255 255 / .18); }
    #hint { position: fixed; top: 24px; left: 50%; transform: translateX(-50%);
      padding: 11px 14px; border-radius: 8px; font-size: 13px; white-space: nowrap; pointer-events: none; }
    #toast { position: fixed; top: 24px; left: 50%; transform: translateX(-50%);
      padding: 11px 14px; border-radius: 8px; font-size: 14px; font-variant-numeric: tabular-nums;
      pointer-events: none; opacity: 0; transition: opacity .2s; }
    #toast.show { opacity: 1; transition: none; }
  `;

  function getUi() {
    if (ui) return ui;
    const host = el('div');
    host.setAttribute('popover', 'manual');
    for (const [name, value] of Object.entries({
      all: 'initial', position: 'fixed', inset: '0', width: '100vw', height: '100vh',
      'max-width': 'none', 'max-height': 'none', margin: '0', padding: '0', border: '0',
      background: 'none', overflow: 'visible', 'pointer-events': 'none',
    })) host.style.setProperty(name, value, 'important');

    const root = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
    const dim = svgEl('svg', { id: 'dim' });
    const border = el('div', { id: 'border' },
      // Blurred from the outside: a mask on the same element would cut the blur off.
      el('div', { className: 'halo' }, el('div', { className: 'ring' })),
      el('div', { className: 'ring' }));
    const layers = el('div', { id: 'layers' }, dim, border);
    const toast = el('div', { id: 'toast' });
    toast.setAttribute('role', 'status');
    root.append(layers, toast);
    // Keep player shortcuts (arrows, space) from firing while using our sliders.
    for (const type of ['keydown', 'keyup', 'keypress', 'click', 'dblclick', 'wheel',
      'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu']) {
      host.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
    }
    ui = { host, root, layers, dim, border, toast };
    raise();
    return ui;
  }

  function fullscreenTarget() {
    let node = document.fullscreenElement;
    while (node instanceof HTMLElement) {
      const inner = chrome.dom.openOrClosedShadowRoot(node)?.fullscreenElement;
      if (!inner) break;
      node = inner;
    }
    return node;
  }
  // These cannot hold our controls, so in fullscreen they can only be looked at.
  const isSealed = (node) => Boolean(node?.matches('video, iframe, object, embed, canvas, img'));

  // While something is fullscreen the browser ignores clicks outside it, so the
  // controls move inside. The top layer is last-in-front, hence hide and show.
  function raise() {
    if (!ui) return;
    const full = fullscreenTarget();
    const home = full && !isSealed(full) ? full : document.documentElement;
    if (ui.host.parentNode !== home) home.append(ui.host);
    if (ui.host.matches(':popover-open')) ui.host.hidePopover();
    ui.host.showPopover();
  }
  document.addEventListener('fullscreenchange', () => {
    raise();
    regions.forEach((region) => region.render());
  });

  // The layout is completely different in fullscreen, so an area only shows in
  // the mode it was made in.
  const isShown = (region) => region.full === Boolean(document.fullscreenElement);

  let toastTimer;
  function showToast(text) {
    const { toast } = getUi();
    toast.textContent = text;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 1100);
  }

  // ---------- Drawn areas ----------

  function dragging(handle, onMove, onEnd = () => {}) {
    handle.addEventListener('pointerdown', (down) => {
      if (down.button !== 0 || down.target.closest('input, button')) return;
      down.preventDefault();
      handle.setPointerCapture(down.pointerId);
      handle.classList.add('held');
      const move = (event) => onMove(event, down);
      const stop = (event) => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', stop);
        handle.removeEventListener('pointercancel', stop);
        handle.classList.remove('held');
        onEnd(event, down);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', stop);
      handle.addEventListener('pointercancel', stop);
    });
  }

  function place(node, { x, y, w, h }) {
    Object.assign(node.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  }

  function rectBetween(a, b) {
    const clamp = (value, max) => Math.min(max, Math.max(0, value));
    const [x1, x2] = [a, b].map((e) => clamp(e.clientX, innerWidth)).sort((p, q) => p - q);
    const [y1, y2] = [a, b].map((e) => clamp(e.clientY, innerHeight)).sort((p, q) => p - q);
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }

  // The panel under the pointer: skips tiny things like a single word or icon.
  function panelAt({ clientX, clientY }) {
    let node = document.elementsFromPoint(clientX, clientY).find((n) => n !== ui.host);
    while (node && node !== document.body && node !== document.documentElement) {
      const r = node.getBoundingClientRect();
      if (r.width >= 120 && r.height >= 60) {
        return rectBetween({ clientX: r.left, clientY: r.top }, { clientX: r.right, clientY: r.bottom });
      }
      node = node.parentElement ?? node.getRootNode().host;
    }
    return null;
  }

  let cancelPick = null;
  function pickRegion() {
    if (cancelPick) return;
    if (isSealed(fullscreenTarget())) {
      showToast('Leave fullscreen to select an area on this player');
      return;
    }
    if (!settings.on) save({ on: true });
    const { root, toast } = getUi();
    toast.classList.remove('show');
    raise();
    const box = el('div', { id: 'box', hidden: true });
    const hint = el('div', { id: 'hint', textContent: 'Click a panel, or drag a box. Esc to cancel.' });
    const picker = el('div', { id: 'picker' }, box, hint);
    root.append(picker);

    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelPick();
    };
    cancelPick = () => {
      window.removeEventListener('keydown', onKey, true);
      picker.remove();
      cancelPick = null;
    };
    window.addEventListener('keydown', onKey, true);

    const isClick = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) < 6;
    picker.addEventListener('pointermove', (event) => {
      if (event.buttons) return;
      const rect = panelAt(event);
      box.hidden = !rect;
      if (rect) place(box, rect);
    });
    dragging(picker, (event, start) => {
      if (isClick(start, event)) return;
      box.hidden = false;
      place(box, rectBetween(start, event));
    }, (event, start) => {
      if (!cancelPick) return;
      const rect = isClick(start, event) ? panelAt(event) : rectBetween(start, event);
      box.hidden = true;
      if (event.type === 'pointercancel' || !rect || rect.w < 24 || rect.h < 24) return;
      cancelPick();
      addRegion(rect);
    });
  }

  const AREAS_KEY = `areas:${site}`;
  function saveAreas() {
    const kept = regions.filter((region) => region.kept)
      .map(({ x, y, w, h, brightness, shadows, full }) => ({ x, y, w, h, brightness, shadows, full }));
    if (kept.length) chrome.storage.local.set({ [AREAS_KEY]: kept });
    else chrome.storage.local.remove(AREAS_KEY);
  }

  let regionCount = 0;
  function addRegion(saved) {
    const { layers, root } = getUi();
    const region = {
      brightness: 140, shadows: 0, kept: false, full: Boolean(document.fullscreenElement), ...saved,
    };
    const changed = () => region.kept && saveAreas();
    const liftId = `area-${++regionCount}`;
    const area = el('div', { className: 'region' });
    const bar = el('div', { className: 'bar', title: 'Drag to move' });
    const grip = el('div', { className: 'grip', title: 'Drag to resize' });

    const slider = (text, name) => {
      const [min, max] = GLOW_LIMITS[name];
      const input = el('input', { type: 'range', min, max, step: 5, value: region[name] });
      const output = el('output');
      input.addEventListener('input', () => {
        region[name] = Number(input.value);
        render();
        changed();
      });
      bar.append(el('label', {}, text, input, output));
      return () => { output.textContent = `${region[name]}%`; };
    };
    const updates = [slider('Light', 'brightness'), slider('Shadows', 'shadows')];
    const keep = el('button', {
      type: 'button', className: 'keep', textContent: 'Keep', title: 'Bring this area back on every visit to this site',
    });
    keep.addEventListener('click', () => {
      region.kept = !region.kept;
      render();
      saveAreas();
    });
    const close = el('button', { type: 'button', textContent: '×', title: 'Remove this area' });
    close.setAttribute('aria-label', 'Remove this area');
    bar.append(keep, close);

    function render() {
      updates.forEach((update) => update());
      setLift(root, liftId, region);
      keep.setAttribute('aria-pressed', region.kept);
      for (const node of [area, bar, grip]) node.hidden = !isShown(region);
      area.style.backdropFilter = filterCss(region, liftId) || 'none';
      place(area, region);
      // Keep the controls reachable even when the area touches a screen edge.
      const barWidth = 460;
      const left = Math.max(4, Math.min(region.x + 6, innerWidth - 24));
      bar.style.left = `${left}px`;
      bar.style.setProperty('--shift', `${Math.min(0, innerWidth - barWidth - left)}px`);
      bar.style.top = `${Math.max(4, Math.min(region.y + 6, innerHeight - 40))}px`;
      grip.style.left = `${Math.min(region.x + region.w, innerWidth) - 16}px`;
      grip.style.top = `${Math.min(region.y + region.h, innerHeight) - 16}px`;
    }
    const keepInWindow = () => {
      region.x = Math.max(0, Math.min(region.x, innerWidth - 40));
      region.y = Math.max(0, Math.min(region.y, innerHeight - 40));
      render();
    };

    let origin = null;
    dragging(bar, (event, start) => {
      origin ??= { x: region.x, y: region.y };
      region.x = origin.x + event.clientX - start.clientX;
      region.y = origin.y + event.clientY - start.clientY;
      keepInWindow();
    }, () => {
      origin = null;
      changed();
    });
    dragging(grip, (event) => {
      region.w = Math.max(24, event.clientX + 8 - region.x);
      region.h = Math.max(24, event.clientY + 8 - region.y);
      render();
    }, changed);
    for (const handle of [bar, grip]) {
      handle.addEventListener('pointerenter', () => area.classList.add('active'));
      handle.addEventListener('pointerleave', () => area.classList.remove('active'));
    }
    window.addEventListener('resize', keepInWindow);
    region.render = render;
    region.remove = () => {
      window.removeEventListener('resize', keepInWindow);
      setLift(root, liftId);
      area.remove();
      bar.remove();
      grip.remove();
      regions.splice(regions.indexOf(region), 1);
      changed();
    };
    close.addEventListener('click', region.remove);

    layers.append(area, bar, grip);
    regions.push(region);
    render();
  }

  // ---------- Settings and messages ----------

  function save(patch) {
    settings = { ...settings, ...patch };
    refresh();
    chrome.storage.local.set({ [glowKey(site)]: settings });
  }

  chrome.storage.local.get(glowKey(site)).then((stored) => {
    settings = { ...GLOW_DEFAULTS, ...stored[glowKey(site)] };
    refresh();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[glowKey(site)];
    if (area !== 'local' || !change) return;
    settings = { ...GLOW_DEFAULTS, ...change.newValue };
    refresh();
  });

  if (!isTop) return;
  chrome.storage.local.get(AREAS_KEY).then((stored) => {
    for (const area of stored[AREAS_KEY] ?? []) addRegion({ ...area, kept: true });
  });
  const step = (amount) => {
    const brightness = glowClamp('brightness', settings.brightness + amount);
    save({ brightness, on: true });
    showToast(`Video ${brightness}%`);
  };
  const actions = {
    hello: () => ({
      site,
      regions: regions.length,
      unreadable: unreadable || [...frameSpots.values()].flat().some((spot) => spot.unreadable),
    }),
    helper: ({ active }) => {
      helperActive = active && asking;
      lastSpots = '';
    },
    brighter: () => step(10),
    dimmer: () => step(-10),
    select: pickRegion,
    toggle: () => {
      save({ on: !settings.on });
      showToast(settings.on ? 'Glow on' : 'Glow off');
    },
    clear: () => [...regions].forEach((region) => region.remove()),
  };
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (Object.hasOwn(actions, message?.glow)) reply(actions[message.glow](message) ?? {});
  });
})();
