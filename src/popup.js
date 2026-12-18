const $ = (id) => document.getElementById(id);
const choices = [...document.querySelectorAll('select, input[type=color]')];
const sliders = [...document.querySelectorAll('input[type=range]')];
const presets = [...document.querySelectorAll('[data-preset]')];
let tabId;
let site;
let settings;

const send = (action) => chrome.tabs.sendMessage(tabId, { glow: action }, { frameId: 0 });

const withPreset = (name) => ({
  ...Object.fromEntries(GLOW_PRESET_KEYS.map((key) => [key, GLOW_DEFAULTS[key]])),
  ...GLOW_PRESETS[name],
});
const matches = (look) => Object.keys(look).every((key) => settings[key] === look[key]);

function render() {
  $('on').checked = settings.on;
  $('auto').checked = settings.auto;
  for (const button of presets) {
    button.setAttribute('aria-pressed', matches(withPreset(button.dataset.preset)));
  }
  document.body.classList.toggle('off', !settings.on);
  for (const slider of sliders) {
    slider.value = settings[slider.name];
    slider.parentElement.querySelector('output').textContent = `${settings[slider.name]}${slider.name === 'borderSize' ? 'px' : '%'}`;
  }
  for (const choice of choices) choice.value = settings[choice.name];
  $('custom').hidden = settings.border !== 'custom';
  $('border-size').hidden = settings.border === 'off';
}

function save(patch) {
  settings = { ...settings, ...patch };
  render();
  chrome.storage.local.set({ [glowKey(site)]: settings });
}

async function start() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  let page;
  try {
    page = await send('hello');
  } catch {
    $('blocked').hidden = false;
    $('controls').hidden = true;
    document.querySelector('.switch').hidden = true;
    return;
  }
  site = page.site;
  $('site').textContent = site;
  $('clear').disabled = page.regions === 0;
  for (const slider of sliders) [slider.min, slider.max] = GLOW_LIMITS[slider.name];
  const stored = await chrome.storage.local.get(glowKey(site));
  settings = { ...GLOW_DEFAULTS, ...stored[glowKey(site)] };
  render();

  for (const slider of sliders) {
    // Moving a slider while Glow is off should visibly do something.
    slider.addEventListener('input', () => save({ [slider.name]: Number(slider.value), on: true }));
  }
  for (const choice of choices) {
    choice.addEventListener('input', () => save({ [choice.name]: choice.value, on: true }));
  }
  for (const button of presets) {
    button.addEventListener('click', () => save(withPreset(button.dataset.preset)));
  }
  $('auto').addEventListener('change', () => save({ auto: $('auto').checked, on: true }));
  const refreshNotes = async () => {
    const { unreadable } = await send('hello');
    const reasons = [
      settings.auto && 'Auto is off here, use Lift shadows',
      settings.border === 'video' && 'the border uses the Aurora colours',
    ].filter(Boolean);
    $('unreadable').hidden = !unreadable || !reasons.length;
    $('unreadable').textContent = `This video is protected and can't be read, so ${reasons.join(' and ')}.`;

    const helper = settings.boost ? await chrome.runtime.sendMessage({ glowStatus: true }) : null;
    let note = '';
    if (helper && !helper.running) note = 'Start GlowHelper.exe from the helper folder to use Real brightness.';
    else if (helper && !helper.backlight) note = "This screen's light can't be changed, so only the rest gets darker.";
    $('helper-note').hidden = !note;
    $('helper-note').textContent = note;
  };
  refreshNotes();
  setInterval(refreshNotes, 500);
  $('on').addEventListener('change', () => save({ on: $('on').checked }));
  $('reset').addEventListener('click', () => save({ ...GLOW_DEFAULTS }));
  $('select').addEventListener('click', async () => {
    await send('select');
    window.close();
  });
  $('clear').addEventListener('click', async () => {
    await send('clear');
    $('clear').disabled = true;
  });
}
start();
