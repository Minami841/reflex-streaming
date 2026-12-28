const { app, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, nativeImage, safeStorage, screen, Tray } = require('electron');
const { randomUUID } = require('node:crypto');
const { isIP } = require('node:net');
const os = require('node:os');
const { readFile, writeFile, mkdir, appendFile, open, rename, unlink, stat } = require('node:fs/promises');
const { execFileSync, fork, spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');
const WebSocket = require('ws');
const { Bonjour } = require('bonjour-service');
const { createInputRouter } = require('./gamepad.cjs');
const { minimizeToTray } = require('./window-lifecycle.cjs');

app.setAppUserModelId('com.reflex.streaming.host');
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });
}
app.commandLine.appendSwitch('enable-webrtc-hw-encoding');
app.commandLine.appendSwitch('enable-webrtc-hw-decoding');
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');

if (app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', path.join(app.getPath('appData'), 'reflex-desktop-host'));
}
const settingsPath = path.join(app.getPath('userData'), 'host-settings.json');
let window;
let viewerWindow;
let tray;
let viewerWindowRequest = 0;
let quitting = false;
let socket;
let sessionCookie;
let activeViewerId;
let pendingViewerId;
let inputHelper;
let cursorHelper;
let reconnectTimer;
let captureDisplay;
let bonjour;
let advertisedService;
let localServerProcess;
let localServerStartPromise;
let localServerExit;
let localServerRunning = false;
let vpsDeploymentProcess;
let localServerConfiguration = { port: 4173, allowRegistration: false, https: false };
let userRequestedLogout = false;
let settings = {
  deviceId: randomUUID(), serverUrl: 'http://127.0.0.1:4173', deviceName: 'Gaming PC',
  username: '', keepConsoleVisible: false, autoStart: false
};

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  await loadSettings();
  installIpcHandlers();
  const password = settings.autoStart ? readSavedPassword() : '';
  const backgroundLaunch = app.commandLine.hasSwitch('background') && Boolean(password);
  const trayReady = await createTray().then(() => true, () => false);
  createWindow({ showOnReady: !(backgroundLaunch && trayReady) });
});

app.on('before-quit', () => {
  quitting = true;
  userRequestedLogout = true;
  clearTimeout(reconnectTimer);
  closeInputHelper();
  socket?.close();
  localServerProcess?.kill();
  vpsDeploymentProcess?.kill();
  stopAdvertising();
  removeTray();
});

function installIpcHandlers() {
  ipcMain.handle('host:get-settings', () => ({
    deviceId: settings.deviceId, serverUrl: settings.serverUrl, deviceName: settings.deviceName,
    username: settings.username, keepConsoleVisible: settings.keepConsoleVisible,
    autoStart: settings.autoStart === true,
    password: readSavedPassword(), platform: getHostPlatform(),
    captureDisplaySourceId: settings.captureDisplaySourceId || '',
    allowClipboard: settings.allowClipboard === true,
    allowFiles: settings.allowFiles === true,
    allowRemoteDisplays: settings.allowRemoteDisplays === true,
    wakeTargets: settings.wakeTargets || {}
  }));
  ipcMain.handle('host:get-devices', getDevices);
  ipcMain.handle('host:get-server-status', getServerStatus);
  ipcMain.handle('host:start-local-server', (_event, configuration) => startLocalServer(configuration));
  ipcMain.handle('host:stop-local-server', stopLocalServer);
  ipcMain.handle('host:deploy-vps', (_event, configuration) => deployToVps(configuration));
  ipcMain.handle('host:choose-server-file', (_event, kind) => chooseServerFile(kind));
  ipcMain.handle('host:choose-session-file', (_event, viewerId) => chooseSessionFile(viewerId));
  ipcMain.handle('host:discover-servers', discoverLocalServers);
  ipcMain.handle('host:set-session-tools', setSessionTools);
  ipcMain.handle('host:configure-wake', (_event, deviceId, options) => configureWake(deviceId, options));
  ipcMain.handle('host:wake-device', (_event, deviceId) => wakeDevice(deviceId));
  ipcMain.handle('host:open-viewer', (_event, deviceId) => openViewer(deviceId));
  ipcMain.handle('host:get-display-source', (_event, sourceId) => getDisplaySource(sourceId));
  ipcMain.handle('host:list-display-sources', listDisplaySources);
  ipcMain.handle('host:set-capture-display', (_event, sourceId, viewerId, persist) => setCaptureDisplaySource(sourceId, viewerId, persist));
  ipcMain.handle('host:clipboard-read', (_event, viewerId) => {
    if (!isActiveViewer(viewerId) || settings.allowClipboard !== true) return { ok: false };
    return { ok: true, text: clipboard.readText().slice(0, 16_000) };
  });
  ipcMain.handle('host:clipboard-write', (_event, viewerId, text) => {
    if (!isActiveViewer(viewerId) || settings.allowClipboard !== true || typeof text !== 'string' || text.length > 16_000) return { ok: false };
    clipboard.writeText(text);
    return { ok: true };
  });
  ipcMain.handle('host:save-received-file', (_event, viewerId, filename, bytes) => saveReceivedFile(viewerId, filename, bytes));
  ipcMain.handle('host:login', async (_event, credentials) => login(credentials));
  ipcMain.handle('host:show-window', () => {
    if (window && !window.isDestroyed()) {
      window.show();
      window.focus();
    }
    return { ok: true };
  });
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
    socket.send(JSON.stringify({ type: 'viewer:end', viewerId: activeViewerId, interrupted: message.interrupted === true }));
    activeViewerId = undefined;
    closeInputHelper();
    restoreHostWindow();
  });

  ipcMain.on('host:input', (_event, input) => {
    if (!activeViewerId || input?.viewerId !== activeViewerId || !captureDisplay || !inputHelper || inputHelper.exitCode !== null) return;
    if (!['key', 'pointer', 'pointer-motion', 'wheel', 'gamepad-state'].includes(input.type)) return;
    if (JSON.stringify(input).length > 2048) return;
    const routedInput = { ...input };
    delete routedInput.absoluteX;
    delete routedInput.absoluteY;
    if (Number.isFinite(input.x) && Number.isFinite(input.y)) {
      const bounds = captureDisplay.bounds;
      const point = {
        x: Math.round(bounds.x + Math.max(0, Math.min(1, input.x)) * (bounds.width - 1)),
        y: Math.round(bounds.y + Math.max(0, Math.min(1, input.y)) * (bounds.height - 1))
      };
      const native = process.platform === 'win32' ? screen.dipToScreenPoint(point) : point;
      routedInput.absoluteX = native.x;
      routedInput.absoluteY = native.y;
    }
    inputHelper.routeInput(routedInput);
  });
}

function isActiveViewer(viewerId) {
  return Boolean(activeViewerId) && viewerId === activeViewerId;
}

async function enumerateSources(includeWindows) {
  const captures = await desktopCapturer.getSources({ types: includeWindows ? ['screen', 'window'] : ['screen'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
  const displays = screen.getAllDisplays();
  return captures.map((capture) => {
    const display = displays.find((entry) => String(entry.id) === capture.display_id);
    const window = capture.id.startsWith('window:');
    const size = display?.size || capture.thumbnail.getSize();
    return {
      id: capture.id,
      name: window ? capture.name : display?.label || capture.name,
      kind: window ? 'window' : 'screen',
      display,
      width: size.width,
      height: size.height
    };
  });
}

async function listDisplaySources() {
  const sources = await enumerateSources(true);
  return sources.map(({ display, ...source }) => source);
}

async function getDisplaySource(requestedSourceId) {
  if (!activeViewerId) throw new Error('Approve a viewer before capturing the desktop.');
  const selectedId = requestedSourceId || settings.captureDisplaySourceId;
  const sources = await enumerateSources(selectedId?.startsWith('window:'));
  const screens = sources.filter((entry) => entry.kind === 'screen');
  const source = selectedId ? sources.find((entry) => entry.id === selectedId) :
    screens.find((entry) => entry.display?.id === screen.getPrimaryDisplay().id) || screens[0];
  if (!source) throw new Error('所选采集来源已关闭或不可用，请重新选择。');
  return { sourceId: source.id, displaySize: { width: source.width, height: source.height }, kind: source.kind };
}

async function setCaptureDisplaySource(sourceId, viewerId, persist) {
  if (typeof sourceId !== 'string' || (viewerId && !isActiveViewer(viewerId))) return { ok: false };
  // Persist monitor selection only. Window IDs can be reused by a later process.
  const source = sourceId && (await enumerateSources(sourceId.startsWith('window:'))).find((entry) => entry.id === sourceId);
  if ((sourceId && !source) || (viewerId && !isActiveViewer(viewerId))) return { ok: false };
  if (viewerId) {
    const nextDisplay = source?.kind === 'screen' ? source.display : undefined;
    if (captureDisplay?.id !== nextDisplay?.id) closeInputHelper();
    captureDisplay = nextDisplay;
    if (captureDisplay && !inputHelper) startInputHelper();
  }
  if (persist) {
    settings.captureDisplaySourceId = source?.kind === 'screen' ? source.id : '';
    await saveSettings();
  }
  return { ok: true, controllable: Boolean(captureDisplay) };
}

async function setSessionTools(_event, options) {
  if (typeof options?.clipboard !== 'boolean' || typeof options?.files !== 'boolean' ||
      typeof options?.remoteDisplays !== 'boolean') return { ok: false };
  settings.allowClipboard = options.clipboard;
  settings.allowFiles = options.files;
  settings.allowRemoteDisplays = options.remoteDisplays;
  await saveSettings();
  return { ok: true };
}

const fileLimit = 16 * 1024 * 1024;

async function chooseSessionFile(viewerId) {
  if (!isActiveViewer(viewerId) || settings.allowFiles !== true) return { canceled: true };
  const result = await dialog.showOpenDialog(window, { title: '选择要发送的文件', properties: ['openFile'] });
  if (result.canceled || !result.filePaths.length) return { canceled: true };
  const handle = await open(result.filePaths[0], 'r');
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > fileLimit) return { canceled: true, message: '请选择不超过 16 MiB 的普通文件。' };
    const bytes = Buffer.alloc(metadata.size + 1);
    const { bytesRead } = await handle.read({ buffer: bytes, length: bytes.length, position: 0 });
    if (!isActiveViewer(viewerId) || settings.allowFiles !== true) return { canceled: true };
    if (bytesRead !== metadata.size) return { canceled: true, message: '文件在读取时发生变化，请重新选择。' };
    return { canceled: false, name: path.basename(result.filePaths[0]), bytes: Uint8Array.from(bytes.subarray(0, bytesRead)) };
  } finally {
    await handle.close();
  }
}

async function saveReceivedFile(viewerId, filename, bytes) {
  if (!isActiveViewer(viewerId) || settings.allowFiles !== true || typeof filename !== 'string' ||
      filename.length < 1 || filename.length > 200 || !(bytes instanceof Uint8Array) || bytes.byteLength > fileLimit) return { ok: false };
  const safeName = filename.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'reflex-file';
  const result = await dialog.showSaveDialog(window, { title: '保存远程文件', defaultPath: safeName });
  if (result.canceled || !result.filePath || !isActiveViewer(viewerId) || settings.allowFiles !== true) return { ok: false };
  await writeFile(result.filePath, bytes);
  return { ok: true };
}

async function discoverLocalServers() {
  const discovery = new Bonjour({}, () => {});
  const browser = discovery.find({ type: 'reflex', protocol: 'tcp' });
  const servers = new Map();
  return new Promise((resolve) => {
    setTimeout(() => {
      browser.stop();
      discovery.destroy();
      resolve([...servers.values()].slice(0, 16));
    }, 1800);
    browser.on('up', (service) => {
      const address = service.addresses?.find((entry) => isIP(entry) === 4) || service.addresses?.find((entry) => isIP(entry) === 6);
      if (!Number.isInteger(service.port) || service.port < 1 || service.port > 65535) return;
      const secure = service.txt?.secure === 'true';
      const domain = service.txt?.domain;
      const host = secure ? typeof domain === 'string' && isDnsName(domain) && domain
        : address && (isIP(address) === 6 ? `[${address}]` : address);
      if (!host) return;
      const url = `${secure ? 'https' : 'http'}://${host}:${service.port}`;
      servers.set(url, { name: service.name || 'Reflex Server', url });
    });
    browser.on('error', () => {});
  });
}

async function configureWake(deviceId, configuration) {
  if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(deviceId)) return { ok: false };
  if (configuration === null) {
    if (settings.wakeTargets) delete settings.wakeTargets[deviceId];
    await saveSettings();
    return { ok: true };
  }
  const mac = String(configuration?.mac || '').replace(/[:-]/g, '').toUpperCase();
  const broadcast = String(configuration?.broadcast || '255.255.255.255');
  if (!/^[A-F0-9]{12}$/.test(mac) || !localBroadcastAddresses().has(broadcast)) return { ok: false, message: '请填写有效的 MAC 地址和本机所在网段的 IPv4 广播地址。' };
  settings.wakeTargets = { ...(settings.wakeTargets || {}), [deviceId]: { mac, broadcast } };
  await saveSettings();
  return { ok: true, target: settings.wakeTargets[deviceId] };
}

function localBroadcastAddresses() {
  const addresses = new Set(['255.255.255.255']);
  for (const entry of Object.values(os.networkInterfaces()).flat()) {
    if (entry.internal || entry.family !== 'IPv4') continue;
    const mask = entry.netmask.split('.').map(Number);
    const broadcast = entry.address.split('.').map((octet, index) => Number(octet) | (~mask[index] & 255));
    addresses.add(broadcast.join('.'));
  }
  return addresses;
}

async function wakeDevice(deviceId) {
  const targets = settings.wakeTargets || {};
  const target = Object.hasOwn(targets, deviceId) && targets[deviceId];
  if (!target || !localBroadcastAddresses().has(target.broadcast) || !/^[A-F0-9]{12}$/.test(target.mac)) return { ok: false, message: '请配置 MAC 地址和当前网段的广播地址。' };
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), Buffer.from(target.mac.repeat(16), 'hex')]);
  const datagram = require('node:dgram').createSocket('udp4');
  try {
    await new Promise((resolve, reject) => {
      datagram.once('error', reject);
      datagram.bind(0, () => {
        try {
          datagram.setBroadcast(true);
          datagram.send(packet, 9, target.broadcast, (error) => error ? reject(error) : resolve());
        } catch (error) {
          reject(error);
        }
      });
    });
    return { ok: true };
  } catch {
    return { ok: false, message: '未能向本机网络发送唤醒包。' };
  } finally {
    try { datagram.close(); } catch {}
  }
}

const localStateFile = () => path.join(app.getPath('userData'), 'reflex-server', 'reflex-state.json');

async function getServerStatus() {
  const initialized = await stat(localStateFile()).then(() => true, (error) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  return {
    running: localServerRunning,
    busy: Boolean(localServerStartPromise || (localServerProcess && !localServerRunning)),
    initialized,
    ...localServerConfiguration,
    addresses: localServerRunning ? getLocalServerAddresses(localServerConfiguration) : []
  };
}

async function startLocalServer(configuration) {
  if (localServerStartPromise || localServerProcess) return { ok: false, message: '请先停止当前本机服务器。' };
  localServerStartPromise = launchLocalServer(configuration);
  try {
    return await localServerStartPromise;
  } finally {
    localServerStartPromise = undefined;
  }
}

async function launchLocalServer(configuration) {
  const port = Number(configuration?.port);
  const username = String(configuration?.username ?? '').trim();
  const password = String(configuration?.password ?? '');
  const allowRegistration = configuration?.allowRegistration === true;
  const https = configuration?.https === true;
  const advertise = configuration?.advertise === true;
  const domain = https ? String(configuration.domain ?? '').trim().toLowerCase() : '';
  const certificate = https ? String(configuration.certificate ?? '').trim() : '';
  const privateKey = https ? String(configuration.privateKey ?? '').trim() : '';
  const turnUrls = https ? String(configuration.turnUrls ?? '').trim() : '';
  const turnSecret = https ? String(configuration.turnSecret ?? '') : '';
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, message: '端口需要在 1 到 65535 之间。' };
  if (https && (!isDnsName(domain) || !certificate || !privateKey)) {
    return { ok: false, message: '公网 HTTPS 需要填写域名，并选择 PEM 证书链和私钥。' };
  }
  if (turnUrls || turnSecret) {
    if (!turnUrls || !turnSecret || turnUrls.split(',').some((url) => !/^turns?:[^\s]+$/i.test(url.trim()))) {
      return { ok: false, message: '请同时填写 TURN 地址与共享密钥。多个地址用逗号分隔。' };
    }
  }
  const { initialized } = await getServerStatus();
  if (!initialized && (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username) || password.length < 12 || password.length > 128)) {
    return { ok: false, message: '首次启动需要 3 到 32 位的管理员账号及 12 到 128 位的密码。' };
  }

  const runtime = app.isPackaged ? path.join(process.resourcesPath, 'server-runtime') : path.join(__dirname, '..');
  const worker = path.join(app.isPackaged ? runtime : __dirname, 'server-worker.cjs');
  let startupError = '';
  const child = fork(worker, [], {
    cwd: runtime,
    execArgv: [],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(port),
      STATE_FILE: localStateFile(),
      REFLEX_BIND_HOST: '',
      REFLEX_ADMIN_USERNAME: initialized ? '' : username,
      REFLEX_ADMIN_PASSWORD: initialized ? '' : password,
      REFLEX_ALLOW_REGISTRATION: String(allowRegistration),
      REFLEX_TLS_CERT: certificate,
      REFLEX_TLS_KEY: privateKey,
      TURN_URL: turnUrls,
      TURN_SECRET: turnSecret
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true
  });
  localServerProcess = child;

  const exited = new Promise((resolve) => child.once('close', resolve));
  localServerExit = exited;
  exited.then((code) => {
    if (localServerProcess !== child) return;
    localServerProcess = undefined;
    localServerRunning = false;
    localServerExit = undefined;
    stopAdvertising();
    sendToWindow({ type: 'host:local-server-stopped', code });
  });
  const ready = await new Promise((resolve) => {
    const finish = (result) => {
      clearTimeout(timeout);
      resolve(result);
    };
    const timeout = setTimeout(() => finish(false), 10000);
    child.once('message', (message) => {
      startupError = message?.startupError;
      finish(message?.ready === true);
    });
    exited.then(() => finish(false));
    child.once('error', () => finish(false));
  });

  if (!ready || localServerProcess !== child) {
    if (localServerProcess === child) child.kill();
    if (startupError === 'EADDRINUSE') return { ok: false, message: '端口已被占用，请更换监听端口。' };
    if (startupError === 'EACCES') return { ok: false, message: '无权访问端口或证书文件，请检查权限。' };
    return { ok: false, message: '本机服务器启动失败，请检查端口、账号数据和证书文件。' };
  }

  localServerRunning = true;
  localServerConfiguration = { port, allowRegistration, https, domain, certificate, privateKey, turnUrls, advertise };
  if (advertise) {
    try {
      bonjour = new Bonjour({}, () => {});
      advertisedService = bonjour.publish({
        name: `Reflex - ${os.hostname()}-${port}`,
        type: 'reflex',
        port,
        txt: https ? { secure: 'true', domain } : { secure: 'false' }
      });
      advertisedService.on('error', () => {});
    } catch {
      stopAdvertising();
    }
  }
  settings.localServer = localServerConfiguration;
  await saveSettings().catch(() => {});
  return {
    ok: true,
    ...await getServerStatus(),
    initialAdmin: !initialized,
    username: !initialized ? username : undefined,
    password: !initialized ? password : undefined,
    busy: false
  };
}

function stopAdvertising() {
  const current = bonjour;
  bonjour = undefined;
  if (!advertisedService) {
    current?.destroy();
    return;
  }
  const service = advertisedService;
  advertisedService = undefined;
  service.stop(() => current?.destroy());
}

async function stopLocalServer() {
  if (!localServerProcess) return { ok: true };
  if (!localServerRunning || !localServerProcess.kill()) return { ok: false };
  localServerRunning = false;
  await localServerExit;
  return { ok: true };
}

function isDnsName(domain) {
  return domain.length <= 253 && domain.includes('.') && domain.split('.').every((label) =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)
  );
}

function getLocalServerAddresses({ port, https, domain }) {
  if (https) return ['https://' + domain + (port === 443 ? '' : ':' + port)];
  const addresses = new Set(['http://127.0.0.1:' + port, 'http://[::1]:' + port]);
  for (const interfaces of Object.values(os.networkInterfaces())) {
    for (const network of interfaces ?? []) {
      if (network.internal || /^(169\.254\.|fe80:)/i.test(network.address)) continue;
      const host = network.family === 'IPv6' ? '[' + network.address + ']' : network.address;
      addresses.add('http://' + host + ':' + port);
    }
  }
  return [...addresses];
}

async function chooseServerFile(kind) {
  const titles = { ssh: '选择 SSH 私钥', certificate: '选择 PEM 证书链', privateKey: '选择 PEM 私钥' };
  if (!Object.hasOwn(titles, kind)) return { canceled: true };
  const result = await dialog.showOpenDialog(window, { title: titles[kind], properties: ['openFile'] });
  return result.canceled ? { canceled: true } : { canceled: false, path: result.filePaths[0] };
}

function quotePosix(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function deployToVps(configuration) {
  if (vpsDeploymentProcess) return { ok: false, message: '已有一个 VPS 部署正在进行。' };
  const host = typeof configuration?.host === 'string' ? configuration.host.trim().replace(/^\[|\]$/g, '') : '';
  const username = typeof configuration?.sshUsername === 'string' ? configuration.sshUsername.trim() : '';
  const sshPort = Number(configuration?.sshPort);
  const keyFile = typeof configuration?.keyFile === 'string' ? configuration.keyFile.trim() : '';
  const reflexDomain = typeof configuration?.reflexDomain === 'string' ? configuration.reflexDomain.trim().toLowerCase() : '';
  const turnDomain = typeof configuration?.turnDomain === 'string' ? configuration.turnDomain.trim().toLowerCase() : '';
  const adminUsername = typeof configuration?.adminUsername === 'string' ? configuration.adminUsername.trim() : 'reflex-admin';
  const adminPassword = typeof configuration?.adminPassword === 'string' ? configuration.adminPassword : '';
  const ipv6 = configuration?.ipv6 === true;
  const validHost = isIP(host) !== 0 || isDnsName(host);

  if (!validHost) return { ok: false, message: '请输入有效的 VPS IPv4、IPv6 或域名。' };
  if (!/^[a-zA-Z0-9._-]{1,32}$/.test(username)) return { ok: false, message: '请输入有效的 SSH 账号。' };
  if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) return { ok: false, message: '请输入有效的 SSH 端口。' };
  if (!isDnsName(reflexDomain) || !isDnsName(turnDomain)) return { ok: false, message: 'Reflex 和 TURN 都需要有效的公网域名。' };
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(adminUsername)) return { ok: false, message: '管理员账号需要在 3 到 32 位之间。' };
  if (adminPassword && !/^[A-Za-z0-9_-]{12,128}$/.test(adminPassword)) return { ok: false, message: '管理员密码需为 12 到 128 位字母、数字、下划线或连字符。' };
  try {
    if (keyFile && !(await stat(keyFile)).isFile()) return { ok: false, message: 'SSH 私钥路径不是一个文件。' };
  } catch {
    return { ok: false, message: '找不到所选 SSH 私钥文件。' };
  }
  if (vpsDeploymentProcess) return { ok: false, message: '已有一个 VPS 部署正在进行。' };

  const installerPath = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'scripts'), 'install-server.sh');
  const installer = await readFile(installerPath, 'utf8').catch(() => '');
  if (!installer) return { ok: false, message: '找不到 VPS 安装脚本，请检查 Reflex 安装文件。' };
  if (vpsDeploymentProcess) return { ok: false, message: '已有一个 VPS 部署正在进行。' };

  const privileged = username === 'root' ? 'env' : 'sudo -n env';
  const environment = [
    'REFLEX_DOMAIN=' + reflexDomain,
    'TURN_DOMAIN=' + turnDomain,
    'REFLEX_ADMIN_USERNAME=' + adminUsername,
    'REFLEX_DOCKER_IPV6=' + (ipv6 ? 'true' : 'false'),
    'REFLEX_UPDATE_CONFIG=true',
    'REFLEX_VERSION=latest',
    ...(adminPassword ? ['REFLEX_ADMIN_PASSWORD=' + adminPassword] : [])
  ];
  const remoteSetup = [
    'set -eu',
    privileged + ' ' + environment.map(quotePosix).join(' ') + " bash -s <<'REFLEX_INSTALLER'",
    installer.replace(/\r\n/g, '\n'),
    'REFLEX_INSTALLER'
  ].join('\n') + '\n';
  const target = `${username}@${host}`;
  const child = spawn('ssh', [
    '-T', '-p', String(sshPort), ...(keyFile ? ['-o', 'IdentitiesOnly=yes', '-i', keyFile] : []),
    '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no',
    '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15', '--', target, 'bash -s'
  ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  vpsDeploymentProcess = child;
  try {
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (message) => sendToWindow({ type: 'host:vps-deploy-output', stream: 'stdout', message: message.slice(-4000) }));
    child.stderr.on('data', (message) => sendToWindow({ type: 'host:vps-deploy-output', stream: 'stderr', message: message.slice(-4000) }));
    const exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
      child.stdin.on('error', () => {});
      child.stdin.end(remoteSetup);
    });
    return exitCode === 0
      ? { ok: true, url: `https://${reflexDomain}` }
      : { ok: false, message: exitCode === null ? 'SSH 部署进程被中断。' : `VPS 部署失败，SSH 返回代码 ${exitCode}。` };
  } catch (error) {
    return { ok: false, message: error.code === 'ENOENT' ? '找不到系统 SSH 客户端。请安装并配置 OpenSSH。' : '无法启动 SSH 部署，请检查系统 SSH 客户端。' };
  } finally {
    if (vpsDeploymentProcess === child) vpsDeploymentProcess = undefined;
  }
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

    const wasAutoStart = settings.autoStart === true;
    const savedPassword = encryptPassword(credentials.password);
    const wantsAutoStart = credentials.autoStart === true;
    settings = {
      ...settings,
      serverUrl: serverUrl.toString().replace(/\/$/, ''),
      deviceName: requestedName,
      username: result.username,
      keepConsoleVisible: credentials.keepConsoleVisible === true,
      savedPassword,
      autoStart: wantsAutoStart && Boolean(savedPassword)
    };
    await saveSettings();
    let autoStartResult = { ok: true };
    if (wantsAutoStart && !savedPassword) {
      const disabled = wasAutoStart ? await applyAutoStart(false) : { ok: true };
      autoStartResult = disabled.ok
        ? { ok: false, message: '系统密钥环不可用，无法保存密码供开机自动登录。' }
        : { ok: false, message: '无法关闭之前的开机启动设置。' };
    } else if (wantsAutoStart || wasAutoStart) {
      autoStartResult = await applyAutoStart(settings.autoStart);
    }
    if (!autoStartResult.ok && settings.autoStart) {
      settings.autoStart = false;
      await saveSettings().catch(() => {});
    }
    updateTrayMenu();
    connectSignaling(serverUrl);
    return {
      ok: true,
      username: result.username,
      passwordSaved: Boolean(savedPassword),
      autoStart: settings.autoStart,
      autoStartMessage: autoStartResult.ok ? '' : autoStartResult.message
    };
  } catch {
    return { ok: false, message: 'Could not reach the Reflex server.' };
  }
}

async function setAutoStart(enabled) {
  if (typeof enabled !== 'boolean') return { ok: false, message: '无效的开机启动设置。' };
  if (enabled && !settings.savedPassword) {
    return { ok: false, message: '请先在系统密钥环中保存登录密码，才能启用开机自动登录。' };
  }
  const previous = settings.autoStart === true;
  const result = await applyAutoStart(enabled);
  if (!result.ok) return result;
  settings.autoStart = enabled;
  try {
    await saveSettings();
  } catch {
    settings.autoStart = previous;
    await applyAutoStart(previous).catch(() => {});
    return { ok: false, message: '无法保存开机启动设置。' };
  }
  if (!enabled && window && !window.isDestroyed()) {
    window.show();
    window.focus();
  }
  sendToWindow({ type: 'host:auto-start', enabled });
  updateTrayMenu();
  return { ok: true, enabled };
}

async function applyAutoStart(enabled) {
  if (!['win32', 'linux'].includes(process.platform)) {
    return { ok: false, message: '开机自动运行仅支持 Windows 和 Linux。' };
  }
  try {
    if (process.platform === 'win32') {
      const args = app.isPackaged
        ? ['--background']
        : [path.resolve(__dirname, '..'), '--background'];
      app.setLoginItemSettings({
        openAtLogin: enabled,
        path: app.getPath('exe'),
        args
      });
    } else {
      await updateLinuxAutostart(enabled);
    }
    return { ok: true };
  } catch {
    return { ok: false, message: '无法更新系统开机启动设置。' };
  }
}

const linuxAutostartPath = () => path.join(
  path.resolve(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')),
  'autostart',
  'reflex.desktop'
);

function escapeDesktopExecArgument(argument) {
  return '"' + argument.replace(/(["\\`$])/g, '\\$1') + '"';
}

async function updateLinuxAutostart(enabled) {
  const target = linuxAutostartPath();
  if (!enabled) {
    await unlink(target).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    return;
  }
  const executable = app.getPath('exe');
  const argumentsList = app.isPackaged
    ? ['--background']
    : [path.resolve(__dirname, '..'), '--background'];
  const exec = [executable, ...argumentsList].map(escapeDesktopExecArgument).join(' ');
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Reflex',
      'Comment=Start Reflex in the background',
      'Exec=' + exec,
      'Terminal=false',
      'StartupNotify=false',
      'X-GNOME-Autostart-enabled=true',
      ''
    ].join('\n'), { mode: 0o600 });
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

async function createTray() {
  if (tray) return;
  if (!app.isReady()) throw new Error('Tray is unavailable before the app is ready.');
  let icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'app-icon-32.png'));
  if (icon.isEmpty()) icon = await app.getFileIcon(app.getPath('exe'), { size: 'small' });
  tray = new Tray(process.platform === 'linux' ? icon.resize({ width: 22, height: 22 }) : icon);
  tray.setToolTip('Reflex');
  updateTrayMenu();
  tray.on('click', () => {
    if (!window || window.isDestroyed()) {
      showMainWindow();
      return;
    }
    if (window.isVisible()) window.hide();
    else {
      window.show();
      window.focus();
    }
  });
  tray.on('double-click', showMainWindow);
}

function showMainWindow() {
  if (!window || window.isDestroyed()) {
    createWindow();
    return;
  }
  window.show();
  window.focus();
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: '打开 Reflex',
      click: showMainWindow
    },
    {
      label: '开机自动运行',
      type: 'checkbox',
      checked: settings.autoStart === true,
      click: async (item) => {
        const result = await setAutoStart(item.checked);
        if (!result.ok) updateTrayMenu();
      }
    },
    { type: 'separator' },
    { label: '退出 Reflex', click: () => app.quit() }
  ]));
}

function removeTray() {
  if (!tray) return;
  tray.destroy();
  tray = undefined;
}

function canStorePassword() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()));
}

function encryptPassword(password) {
  try {
    if (canStorePassword()) {
      return safeStorage.encryptString(password).toString('base64');
    }
  } catch {}
  if (process.platform === 'linux' && process.env.WSL_DISTRO_NAME) {
    try {
      const encrypted = protectInWsl('Protect', Buffer.from(password, 'utf8').toString('base64'));
      if (encrypted) return 'wsl-dpapi:' + encrypted;
    } catch {}
  }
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
      icon: path.join(__dirname, 'assets', 'app-icon-256.png'),
      webPreferences: {
        partition: 'persist:reflex-desktop-viewer', contextIsolation: true, sandbox: true,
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
    captureDisplay = undefined;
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
  let gamepadHelper;
  if (process.platform === 'linux') {
    startLinuxCursorHider();
    helper = spawn(process.execPath, [path.join(__dirname, 'input-helper-linux.cjs')], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'ignore', 'pipe']
    });
    const helperPath = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'gamepad-linux.py');
    gamepadHelper = spawn('/usr/bin/python3', [helperPath], { stdio: ['pipe', 'pipe', 'ignore'] });
    gamepadHelper.on('error', () => {});
    gamepadHelper.stdin.on('error', () => {});
  } else {
    const helperPath = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'input-helper.ps1');
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const escapedHelperPath = helperPath.replace(/'/g, "''");
    const loadHelperInMemory = `$source = [System.IO.File]::ReadAllText('${escapedHelperPath}'); & ([ScriptBlock]::Create($source))`;
    helper = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', loadHelperInMemory], {
      env: {
        ...process.env,
        REFLEX_VIGEM_CLIENT_DLL: process.env.REFLEX_VIGEM_CLIENT_DLL ||
          path.join(app.getPath('userData'), 'Nefarius.ViGEm.Client.dll')
      },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
  }

  inputHelper = helper;
  const currentHelper = inputHelper;
  const nativeGamepad = gamepadHelper || currentHelper;
  let nativeReady = false;
  let latestGamepad;
  let gamepadPending = false;
  const writeNative = (event) => {
    latestGamepad = event;
    if (!nativeReady || !nativeGamepad.stdin.writable) return false;
    if (nativeGamepad.stdin.writableNeedDrain) {
      gamepadPending = true;
    } else {
      gamepadPending = false;
      nativeGamepad.stdin.write(JSON.stringify(event) + '\n');
    }
    return true;
  };
  nativeGamepad.stdin.on('drain', () => {
    if (gamepadPending && inputHelper === currentHelper) writeNative(latestGamepad);
  });
  currentHelper.routeInput = createInputRouter((event) => {
    if (!currentHelper.stdin.writable) return;
    if (event.type === 'pointer-motion' && currentHelper.stdin.writableLength > 4096) return;
    currentHelper.stdin.write(JSON.stringify(event) + '\n');
  }, writeNative);
  readline.createInterface({ input: nativeGamepad.stdout }).on('line', (line) => {
    if (inputHelper !== currentHelper) return;
    const ready = line === 'GAMEPAD_READY';
    if (!ready && line !== 'GAMEPAD_UNAVAILABLE') return;
    nativeReady = ready;
    if (latestGamepad) currentHelper.routeInput(latestGamepad);
  });
  nativeGamepad.on('exit', () => {
    nativeReady = false;
    if (gamepadHelper && inputHelper === currentHelper && latestGamepad) currentHelper.routeInput(latestGamepad);
  });
  currentHelper.stdin.on('error', () => {});
  let shutdownTimer;
  currentHelper.stderr.on('data', (message) => sendToWindow({ type: 'host:error', message: message.toString().trim() }));
  currentHelper.on('error', () => sendToWindow({ type: 'host:error', message: 'Desktop input helper could not be started.' }));
  currentHelper.on('exit', () => {
    clearTimeout(shutdownTimer);
    gamepadHelper?.stdin.end();
    if (inputHelper === currentHelper) {
      inputHelper = undefined;
      if (process.platform === 'linux') closeLinuxCursorHider();
    }
  });
  currentHelper.stopGracefully = () => {
    if (currentHelper.exitCode !== null || currentHelper.killed) return;
    currentHelper.stdin.end();
    gamepadHelper?.stdin.end();
    shutdownTimer = setTimeout(() => {
      if (currentHelper.exitCode === null) currentHelper.kill();
      if (gamepadHelper?.exitCode === null) gamepadHelper.kill();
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
  if (inputHelper) {
    inputHelper.stopGracefully?.();
    inputHelper = undefined;
  }
  closeLinuxCursorHider();
}

function closeLinuxCursorHider() {
  if (!cursorHelper) return;
  const currentCursorHelper = cursorHelper;
  cursorHelper = undefined;
  if (currentCursorHelper.exitCode === null && !currentCursorHelper.killed) {
    currentCursorHelper.stdin.end();
    const shutdownTimer = setTimeout(() => {
      if (currentCursorHelper.exitCode === null) currentCursorHelper.kill();
    }, 1500);
    shutdownTimer.unref();
    currentCursorHelper.once('exit', () => clearTimeout(shutdownTimer));
  }
}

function startLinuxCursorHider() {
  const helperPath = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'cursor-helper-linux.py');
  const helper = spawn('/usr/bin/python3', [helperPath], { stdio: ['pipe', 'pipe', 'pipe'] });
  cursorHelper = helper;
  helper.stdin.on('error', () => {});
  helper.stdout.on('data', (message) => {
    if (cursorHelper === helper && message.toString().includes('CURSOR_HIDDEN')) {
      void appendFile(path.join(app.getPath('userData'), 'host-stream.log'),
        `${new Date().toISOString()} Linux remote pointer hidden during control.\n`).catch(() => {});
    }
  });
  helper.stderr.on('data', (message) => {
    if (cursorHelper === helper) {
      const entry = message.toString().trim().replace(/[\r\n\u0000-\u001f]+/g, ' ').slice(0, 1000);
      void appendFile(path.join(app.getPath('userData'), 'host-stream.log'),
        `${new Date().toISOString()} Linux cursor helper. ${entry}\n`).catch(() => {});
    }
  });
  helper.on('error', () => {
    if (cursorHelper === helper) cursorHelper = undefined;
  });
  helper.on('exit', () => {
    if (cursorHelper === helper) cursorHelper = undefined;
  });
}

function closeSocket() {
  closeViewerWindow();
  const currentSocket = socket;
  socket = undefined;
  if (currentSocket && currentSocket.readyState < WebSocket.CLOSING) currentSocket.close();
  activeViewerId = undefined;
  captureDisplay = undefined;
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

function createWindow({ showOnReady = true } = {}) {
  window = new BrowserWindow({
    width: 1050,
    height: 820,
    minWidth: 880,
    minHeight: 600,
    show: false,
    backgroundColor: '#0b0d12',
    title: 'Reflex',
    icon: path.join(__dirname, 'assets', 'app-icon-256.png'),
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
  window.on('close', (event) => {
    minimizeToTray(event, window, Boolean(tray), quitting);
  });
  window.on('closed', closeViewerWindow);
  window.once('ready-to-show', () => {
    if (showOnReady) window.show();
  });
  window.loadFile(path.join(__dirname, 'index.html'));
}

async function loadSettings() {
  try {
    const savedSettings = JSON.parse(await readFile(settingsPath, 'utf8'));
    settings = { ...settings, ...savedSettings, deviceId: /^[A-Za-z0-9_-]{8,80}$/.test(savedSettings.deviceId) ? savedSettings.deviceId : randomUUID() };
    if (savedSettings.localServer) localServerConfiguration = { ...localServerConfiguration, ...savedSettings.localServer };
  } catch (error) {
    if (error.code !== 'ENOENT') sendToWindow({ type: 'host:error', message: 'Saved host settings could not be read.' });
  }
}

async function saveSettings() {
  await mkdir(path.dirname(settingsPath), { recursive: true });
  await writeFile(settingsPath, JSON.stringify(settings, null, 2), { mode: 0o600 });
}
