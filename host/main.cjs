const { app, BrowserWindow, desktopCapturer, ipcMain, safeStorage, screen } = require('electron');
const { randomUUID } = require('node:crypto');
const { readFile, writeFile, mkdir, appendFile } = require('node:fs/promises');
const { execFileSync, spawn } = require('node:child_process');
const path = require('node:path');
const WebSocket = require('ws');
const { createInputRouter } = require('./gamepad.cjs');

app.setAppUserModelId('com.reflex.streaming.host');
app.commandLine.appendSwitch('enable-webrtc-hw-encoding');
app.commandLine.appendSwitch('enable-webrtc-hw-decoding');
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');

if (app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'reflex-desktop-host'));
const settingsPath = path.join(app.getPath('userData'), 'host-settings.json');
let window;
let viewerWindow;
let viewerWindowRequest = 0;
let socket;
let sessionCookie;
let activeViewerId;
let pendingViewerId;
let inputHelper;
let reconnectTimer;
let userRequestedLogout = false;
let settings = { deviceId: randomUUID(), serverUrl: 'http://127.0.0.1:4173', deviceName: 'Gaming PC', username: '', keepConsoleVisible: false };

app.whenReady().then(async () => {
  await loadSettings();
  installIpcHandlers();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  userRequestedLogout = true;
  clearTimeout(reconnectTimer);
  closeInputHelper();
  socket?.close();
});

function installIpcHandlers() {
  ipcMain.handle('host:get-settings', () => ({
    deviceId: settings.deviceId, serverUrl: settings.serverUrl, deviceName: settings.deviceName,
    username: settings.username, keepConsoleVisible: settings.keepConsoleVisible,
    password: readSavedPassword(), platform: getHostPlatform()
  }));
  ipcMain.handle('host:get-devices', getDevices);
  ipcMain.handle('host:open-viewer', (_event, deviceId) => openViewer(deviceId));
  ipcMain.handle('host:get-display-source', async () => {
    if (!activeViewerId) throw new Error('Approve a viewer before capturing the desktop.');
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1280, height: 720 },
      fetchWindowIcons: false
    });
    const display = screen.getPrimaryDisplay();
    const displayId = String(display.id);
    const source = sources.find((candidate) => candidate.display_id === displayId) ?? sources[0];
    if (!source) throw new Error('No screen is available for capture.');
    const displaySize = screen.getAllDisplays().find((screenDisplay) => String(screenDisplay.id) === source.display_id)?.size;
    return { sourceId: source.id, displaySize: displaySize ?? source.thumbnail.getSize() };
  });
  ipcMain.handle('host:login', async (_event, credentials) => login(credentials));
  ipcMain.handle('host:logout', () => {
    logout();
    sendToWindow({ type: 'host:signed-out' });
    return { ok: true };
  });
  ipcMain.on('host:debug-log', (_event, entry) => {
    if (typeof entry !== 'string' || entry.length > 1000) return;
    void appendFile(path.join(app.getPath('userData'), 'host-stream.log'), `${new Date().toISOString()} ${entry.replace(/[\r\n\u0000-\u001f]+/g, ' ')}\n`).catch(() => {});
  });

  ipcMain.on('host:viewer-response', (_event, response) => {
    if (socket?.readyState !== WebSocket.OPEN || response.viewerId !== pendingViewerId) return;
    socket.send(JSON.stringify({
      type: response.accept ? 'viewer:accept' : 'viewer:reject',
      viewerId: response.viewerId
    }));
    pendingViewerId = undefined;
  });

  ipcMain.on('host:signal', (_event, message) => {
    if (!activeViewerId || message.viewerId !== activeViewerId || socket?.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'signal', target: activeViewerId, payload: message.payload }));
  });

  ipcMain.on('host:viewer-end', (_event, message) => {
    if (!activeViewerId || message.viewerId !== activeViewerId || socket?.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'viewer:end', viewerId: activeViewerId }));
    activeViewerId = undefined;
    closeInputHelper();
    restoreHostWindow();
  });

  ipcMain.on('host:input', (_event, input) => {
    if (!activeViewerId || input?.viewerId !== activeViewerId || !inputHelper || inputHelper.exitCode !== null) return;
    if (JSON.stringify(input).length <= 1024) inputHelper.routeInput(input);
  });
}

async function login(credentials) {
  if (!credentials || typeof credentials.serverUrl !== 'string' || typeof credentials.username !== 'string' || typeof credentials.password !== 'string') {
    return { ok: false, message: 'Enter the server URL, username, and password.' };
  }

  let serverUrl;
  try {
    serverUrl = new URL(credentials.serverUrl.trim());
  } catch {
    return { ok: false, message: 'Enter a valid Reflex server URL.' };
  }
  if (!['http:', 'https:'].includes(serverUrl.protocol) || serverUrl.username || serverUrl.password || serverUrl.search || serverUrl.hash) {
    return { ok: false, message: 'Use an HTTP or HTTPS server address without URL credentials.' };
  }

  serverUrl.pathname = serverUrl.pathname.replace(/\/+$/, '') + '/';
  const requestedName = typeof credentials.deviceName === 'string' ? credentials.deviceName.trim().slice(0, 48) : '';
  if (!requestedName) return { ok: false, message: 'Enter a name for this host.' };

  closeSocket();
  try {
    const response = await fetch(new URL('api/auth/login', serverUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: credentials.username.trim(), password: credentials.password })
    });
    const result = await response.json();
    if (!response.ok) return { ok: false, message: result.message || 'Sign-in failed.' };

    sessionCookie = response.headers.get('set-cookie')?.split(';')[0];
    if (!sessionCookie) return { ok: false, message: 'The server did not return a session cookie.' };

    settings = {
      ...settings,
      serverUrl: serverUrl.toString().replace(/\/$/, ''),
      deviceName: requestedName,
      username: result.username,
      keepConsoleVisible: credentials.keepConsoleVisible === true,
      savedPassword: encryptPassword(credentials.password)
    };
    await saveSettings();
    connectSignaling(serverUrl);
    return { ok: true, username: result.username, passwordSaved: Boolean(settings.savedPassword) };
  } catch {
    return { ok: false, message: 'Could not reach the Reflex server.' };
  }
}

function canStorePassword() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()));
}

function encryptPassword(password) {
  try {
    if (canStorePassword()) return safeStorage.encryptString(password).toString('base64');
    if (process.platform === 'linux' && process.env.WSL_DISTRO_NAME) {
      const encrypted = protectInWsl('Protect', Buffer.from(password, 'utf8').toString('base64'));
      if (encrypted) return 'wsl-dpapi:' + encrypted;
    }
  } catch {}
}

function readSavedPassword() {
  const saved = settings.savedPassword;
  if (typeof saved !== 'string' || !saved) return '';
  try {
    if (saved.startsWith('wsl-dpapi:')) {
      if (process.platform === 'linux' && process.env.WSL_DISTRO_NAME) {
        return Buffer.from(protectInWsl('Unprotect', saved.slice('wsl-dpapi:'.length)), 'base64').toString('utf8');
      }
    } else if (canStorePassword()) {
      return safeStorage.decryptString(Buffer.from(saved, 'base64'));
    }
  } catch {}
  return '';
}

function protectInWsl(operation, input) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    `$result = [Security.Cryptography.ProtectedData]::${operation}($data, $null, $scope)`,
    '[Console]::Write([Convert]::ToBase64String($result))'
  ].join('\n');
  const command = Buffer.from(script, 'utf16le').toString('base64');
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
    input, encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024, stdio: ['pipe', 'pipe', 'ignore']
  }).trim();
}

async function getDevices() {
  const cookie = sessionCookie;
  if (!cookie) return { ok: false };
  try {
    const response = await fetch(new URL('api/devices', settings.serverUrl + '/'), {
      headers: { cookie }, signal: AbortSignal.timeout(5000)
    });
    if (cookie !== sessionCookie || !response.ok) return { ok: false };
    return { ok: true, ...await response.json() };
  } catch {
    return { ok: false };
  }
}

async function openViewer(deviceId) {
  const cookie = sessionCookie;
  if (!cookie) return { ok: false, message: '请先登录 Reflex。' };
  if (typeof deviceId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(deviceId) || deviceId === settings.deviceId) {
    return { ok: false, message: '请选择另一台在线设备。' };
  }

  const request = ++viewerWindowRequest;
  const url = new URL(settings.serverUrl + '/');
  url.searchParams.set('device', deviceId);
  const [name, value] = cookie.split('=', 2);
  if (name !== 'reflex_session' || !value) return { ok: false, message: '请重新登录 Reflex。' };

  if (!viewerWindow || viewerWindow.isDestroyed()) {
    viewerWindow = new BrowserWindow({
      width: 1200, height: 800, minWidth: 760, minHeight: 550, show: false,
      backgroundColor: '#0b0d12', autoHideMenuBar: true,
      webPreferences: {
        partition: 'reflex-desktop-viewer', contextIsolation: true, sandbox: true,
        nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required'
      }
    });
    const contents = viewerWindow.webContents;
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.session.setPermissionRequestHandler((sender, permission, callback) => {
      callback(sender === contents && isViewerPermission(permission));
    });
    contents.session.setPermissionCheckHandler((sender, permission) =>
      sender === contents && isViewerPermission(permission));
  }

  const receiver = viewerWindow;
  try {
    await receiver.webContents.session.cookies.set({
      url: url.origin, name, value, path: '/', httpOnly: true,
      secure: url.protocol === 'https:', sameSite: 'lax'
    });
    if (request !== viewerWindowRequest || cookie !== sessionCookie || receiver.isDestroyed()) return { ok: true };
    await receiver.loadURL(url.toString());
    if (request === viewerWindowRequest && !receiver.isDestroyed()) {
      receiver.show();
      receiver.focus();
    }
    return { ok: true };
  } catch {
    if (request !== viewerWindowRequest || receiver.isDestroyed()) return { ok: true };
    if (!receiver.isVisible()) receiver.destroy();
    return { ok: false, message: '无法打开远程桌面，请检查服务连接。' };
  }
}

function isViewerPermission(permission) {
  return permission === 'pointerLock' || permission === 'fullscreen' || permission === 'gamepad';
}

function closeViewerWindow() {
  ++viewerWindowRequest;
  if (viewerWindow && !viewerWindow.isDestroyed()) viewerWindow.destroy();
  viewerWindow = undefined;
}

function restoreHostWindow() {
  if (!window || window.isDestroyed()) return;
  const watching = viewerWindow && !viewerWindow.isDestroyed() && viewerWindow.isFocused();
  if (watching) return;
  window.restore();
  window.focus();
}

function connectSignaling(serverUrl) {
  userRequestedLogout = false;
  clearTimeout(reconnectTimer);
  const signalUrl = new URL('ws', serverUrl);
  signalUrl.protocol = serverUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  const currentSocket = new WebSocket(signalUrl, { headers: { cookie: sessionCookie } });
  socket = currentSocket;

  currentSocket.on('open', () => {
    if (socket !== currentSocket) return;
    sendToWindow({ type: 'host:signaling', state: 'registering' });
    currentSocket.send(JSON.stringify({
      type: 'host:register',
      deviceId: settings.deviceId,
      name: settings.deviceName,
      platform: getHostPlatform(),
      autoAccept: true
    }));
  });

  currentSocket.on('message', (data) => {
    if (socket === currentSocket) handleServerMessage(data);
  });
  currentSocket.on('error', () => {
    if (socket === currentSocket) sendToWindow({ type: 'host:signaling', state: 'error', message: 'Signaling connection failed.' });
  });
  currentSocket.on('close', () => {
    if (socket !== currentSocket) return;
    socket = undefined;
    activeViewerId = undefined;
    pendingViewerId = undefined;
    closeInputHelper();
    sendToWindow({ type: 'host:signaling', state: userRequestedLogout ? 'offline' : 'reconnecting' });
    sendToWindow({ type: 'host:viewer-ended', message: 'The host session has ended.' });
    if (!userRequestedLogout && sessionCookie) {
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => connectSignaling(new URL(settings.serverUrl)), 2000);
    }
  });
}

function handleServerMessage(data) {
  let message;
  try {
    message = JSON.parse(data.toString());
  } catch {
    sendToWindow({ type: 'host:error', message: 'The server sent an invalid message.' });
    return;
  }

  if (message.type === 'host:ready') {
    sendToWindow({ type: 'host:online', device: message.device, iceServers: message.iceServers });
    return;
  }
  if (message.type === 'viewer:join_requested') {
    if (activeViewerId || pendingViewerId) {
      socket.send(JSON.stringify({ type: 'viewer:reject', viewerId: message.viewerId }));
      return;
    }
    pendingViewerId = message.viewerId;
    sendToWindow({ type: 'host:viewer-request', viewerId: message.viewerId, viewerName: message.viewerName });
    return;
  }
  if (message.type === 'viewer:joined') {
    activeViewerId = message.viewerId;
    startInputHelper();
    sendToWindow({ type: 'host:viewer-accepted', viewerId: message.viewerId, iceServers: message.iceServers });
    if (!settings.keepConsoleVisible && process.env.REFLEX_HOST_KEEP_VISIBLE !== 'true' && window && !window.isDestroyed()) window.minimize();
    return;
  }
  if (message.type === 'viewer:left') {
    const wasActive = message.viewerId === activeViewerId;
    const wasPending = message.viewerId === pendingViewerId;
    if (message.viewerId === activeViewerId) activeViewerId = undefined;
    if (wasPending) {
      pendingViewerId = undefined;
      sendToWindow({ type: 'host:viewer-cancelled', viewerId: message.viewerId });
    }
    if (!wasActive) return;
    closeInputHelper();
    restoreHostWindow();
    sendToWindow({ type: 'host:viewer-ended', message: 'The viewer disconnected.' });
    return;
  }
  if (message.type === 'signal') {
    if (message.from === activeViewerId) {
      sendToWindow({ type: 'host:signal', viewerId: message.from, payload: message.payload });
    }
    return;
  }
  if (message.type === 'session:ended' || message.type === 'session:error') {
    if (message.type === 'session:error' && message.code === 'viewer_unavailable') {
      pendingViewerId = undefined;
      sendToWindow({ type: 'host:viewer-ended', message: message.message });
      return;
    }
    activeViewerId = undefined;
    pendingViewerId = undefined;
    closeInputHelper();
    restoreHostWindow();
    sendToWindow({ type: 'host:viewer-ended', message: message.message || 'The viewer session ended.' });
    return;
  }
  if (message.type === 'devices:changed') sendToWindow({ type: 'host:devices-changed' });
}

function startInputHelper() {
  closeInputHelper();
  if (process.platform !== 'win32' && process.platform !== 'linux') {
    sendToWindow({ type: 'host:error', message: 'Desktop input is supported on Windows and Linux hosts.' });
    return;
  }

  let helper;
  if (process.platform === 'linux') {
    helper = spawn(process.execPath, [path.join(__dirname, 'input-helper-linux.cjs')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'ignore', 'pipe']
    });
  } else {
    const helperPath = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'input-helper.ps1');
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const escapedHelperPath = helperPath.replace(/'/g, "''");
    const loadHelperInMemory = `$source = [System.IO.File]::ReadAllText('${escapedHelperPath}'); & ([ScriptBlock]::Create($source))`;
    helper = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', loadHelperInMemory], {
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe']
    });
  }

  inputHelper = helper;
  const currentHelper = inputHelper;
  currentHelper.routeInput = createInputRouter((event) => {
    if (!currentHelper.stdin.writable) return;
    if (event.type === 'pointer-motion' && currentHelper.stdin.writableLength > 4096) return;
    currentHelper.stdin.write(JSON.stringify(event) + '\n');
  });
  currentHelper.stdin.on('error', () => {});
  let shutdownTimer;
  currentHelper.stderr.on('data', (message) => sendToWindow({ type: 'host:error', message: message.toString().trim() }));
  currentHelper.on('error', () => sendToWindow({ type: 'host:error', message: 'Desktop input helper could not be started.' }));
  currentHelper.on('exit', () => {
    clearTimeout(shutdownTimer);
    if (inputHelper === currentHelper) inputHelper = undefined;
  });
  currentHelper.stopGracefully = () => {
    if (currentHelper.exitCode !== null || currentHelper.killed) return;
    currentHelper.stdin.end();
    shutdownTimer = setTimeout(() => {
      if (currentHelper.exitCode === null) currentHelper.kill();
    }, 1500);
    shutdownTimer.unref();
  };
}

function getHostPlatform() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'linux') return 'linux';
  return process.platform;
}

function closeInputHelper() {
  if (!inputHelper) return;
  inputHelper.stopGracefully?.();
  inputHelper = undefined;
}

function closeSocket() {
  closeViewerWindow();
  const currentSocket = socket;
  socket = undefined;
  if (currentSocket && currentSocket.readyState < WebSocket.CLOSING) currentSocket.close();
  activeViewerId = undefined;
  pendingViewerId = undefined;
  closeInputHelper();
}

function logout() {
  userRequestedLogout = true;
  clearTimeout(reconnectTimer);
  closeSocket();
  sessionCookie = undefined;
  sendToWindow({ type: 'host:signaling', state: 'offline' });
  return { ok: true };
}

function sendToWindow(message) {
  if (window && !window.isDestroyed()) window.webContents.send('host:event', message);
}

function createWindow() {
  window = new BrowserWindow({
    width: 1050,
    height: 720,
    minWidth: 880,
    minHeight: 600,
    show: false,
    backgroundColor: '#0b0d12',
    title: 'Reflex Host',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('closed', closeViewerWindow);
  window.once('ready-to-show', () => window.show());
  window.loadFile(path.join(__dirname, 'index.html'));
}

async function loadSettings() {
  try {
    const savedSettings = JSON.parse(await readFile(settingsPath, 'utf8'));
    settings = { ...settings, ...savedSettings, deviceId: /^[A-Za-z0-9_-]{8,80}$/.test(savedSettings.deviceId) ? savedSettings.deviceId : randomUUID() };
  } catch (error) {
    if (error.code !== 'ENOENT') sendToWindow({ type: 'host:error', message: 'Saved host settings could not be read.' });
  }
}

async function saveSettings() {
  await mkdir(path.dirname(settingsPath), { recursive: true });
  await writeFile(settingsPath, JSON.stringify(settings, null, 2), { mode: 0o600 });
}
