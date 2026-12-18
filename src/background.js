// Forwards keyboard shortcuts to the top frame of the current tab.
async function forward(command, tab) {
  if (!tab?.id) return;
  await tell(tab.id, { glow: command });
}
chrome.commands.onCommand.addListener(forward);

async function tell(tabId, message) {
  try {
    await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  } catch {
    // No content script here (browser pages, web store, tab opened before install).
  }
}

// ---------- Link to the Windows helper ----------
// The helper listens on this computer only. Pages cannot reach it: it checks that the
// caller is this extension, which is why the manifest pins the extension's ID.

const HELPER_URL = 'ws://localhost:47615/';
let socket = null;
let lastTry = 0;
let keepAlive = 0;
let status = null; // what the helper last told us, null while it is not running
let owner = null;  // the tab whose video is being brightened
let request = null;

function connect() {
  if (socket || Date.now() - lastTry < 2000) return;
  lastTry = Date.now();
  socket = new WebSocket(HELPER_URL);
  socket.onopen = () => {
    push();
    // Regular traffic keeps Chrome from putting this worker to sleep. It says nothing
    // about the page, so the helper still notices when a page goes silent.
    keepAlive = setInterval(() => socket.send('ping'), 10000);
  };
  socket.onmessage = (event) => {
    status = JSON.parse(event.data);
    if (owner !== null) tell(owner, { glow: 'helper', active: status.active });
  };
  socket.onclose = () => {
    clearInterval(keepAlive);
    if (status && owner !== null) tell(owner, { glow: 'helper', active: false });
    socket = null;
    status = null;
    if (request) setTimeout(connect, 2500);
  };
}

function push() {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(request ?? {}));
}

function setRequest(tabId, next) {
  if (!next && tabId !== owner) return;
  owner = next ? tabId : null;
  request = next;
  if (request) connect();
  push();
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if ('glowReal' in message && sender.tab) setRequest(sender.tab.id, message.glowReal);
  if (message.glowStatus) {
    connect();
    reply({ running: Boolean(status), backlight: status?.backlight, active: status?.active });
  }
});
chrome.tabs.onRemoved.addListener((tabId) => setRequest(tabId, null));
