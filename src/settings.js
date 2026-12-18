// Shared by the content script and the popup. Settings are stored per site.
const GLOW_DEFAULTS = Object.freeze({
  on: true,
  brightness: 100, // percent, 100 = untouched
  shadows: 0,      // 0-100, lifts dark areas without blowing out highlights
  contrast: 100,   // percent, 100 = untouched
  warmth: 0,       // 0-100, removes blue light from the video
  dim: 0,          // 0-95, how much to darken everything around the video
  auto: false,     // lift shadows by itself whenever a scene is dark
  boost: 0,        // 0-100, raise the real backlight (needs the Windows helper)
  border: 'off',   // 'off', 'video' (colours taken from the picture), 'custom' or a theme
  borderSize: 8,   // pixels
  borderA: '#ff5f6d', // the two colours of the 'custom' border
  borderB: '#4d7cff',
});
const GLOW_LIMITS = Object.freeze({
  brightness: [20, 300],
  shadows: [0, 100],
  contrast: [50, 150],
  warmth: [0, 100],
  dim: [0, 95],
  boost: [0, 100],
  borderSize: [2, 30],
});
const GLOW_PRESETS = Object.freeze({
  dark: { brightness: 110, shadows: 45, contrast: 105 },
  night: { brightness: 85, warmth: 55, dim: 70 },
  focus: { dim: 80 },
});
// Presets only change the picture. Border and real brightness stay as they are.
const GLOW_PRESET_KEYS = ['on', 'brightness', 'shadows', 'contrast', 'warmth', 'dim', 'auto'];
const GLOW_THEMES = Object.freeze({
  sunset: ['#ff512f', '#f09819', '#dd2476'],
  ocean: ['#00c6ff', '#0072ff', '#00f2c3'],
  aurora: ['#00f5a0', '#00d9f5', '#a06bff'],
  neon: ['#ff00cc', '#3333ff', '#00ffd5'],
  gold: ['#ffc94d', '#fff1b8', '#d98e04'],
});
const glowKey = (site) => `site:${site}`;
const glowClamp = (name, value) => {
  const [min, max] = GLOW_LIMITS[name];
  return Math.min(max, Math.max(min, value));
};
