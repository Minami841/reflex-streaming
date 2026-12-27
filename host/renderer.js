const authOverlay = document.querySelector('#auth-overlay');
const loginForm = document.querySelector('#login-form');
const loginButton = document.querySelector('#login-button');
const loginError = document.querySelector('#login-error');
const serverUrlInput = document.querySelector('#server-url');
const deviceNameInput = document.querySelector('#device-name');
const usernameInput = document.querySelector('#username');
const passwordInput = document.querySelector('#password');
const keepConsoleVisibleInput = document.querySelector('#keep-console-visible');
const autoStartInput = document.querySelector('#auto-start');
const appShell = document.querySelector('#app-shell');
const hostPreview = document.querySelector('#host-preview');
const previewEmpty = document.querySelector('#preview-empty');
const previewTitle = document.querySelector('#preview-title');
const previewMessage = document.querySelector('#preview-message');
const previewStatus = document.querySelector('#preview-status');
const previewDot = document.querySelector('#preview-dot');
const topStatusDot = document.querySelector('#top-status-dot');
const topStatusText = document.querySelector('#top-status-text');
const sidebarDot = document.querySelector('#sidebar-state-dot');
const sidebarText = document.querySelector('#sidebar-state-text');
const sidebarAccount = document.querySelector('#sidebar-account');
const sidebarDevices = document.querySelector('#sidebar-devices-list');
const sidebarDevicesState = document.querySelector('#sidebar-devices-state');
const sidebarViewerError = document.querySelector('#sidebar-viewer-error');
const passwordStorageNote = document.querySelector('#password-storage-note');
const deviceTitle = document.querySelector('#device-title');
const platformLabel = document.querySelector('#platform-label');
const audioDescription = document.querySelector('#audio-description');
const hostPlatformFooter = document.querySelector('#host-platform-footer');
const loginPlatformLabel = document.querySelector('#login-platform-label');
const hostDeviceName = document.querySelector('#host-device-name');
const detailDeviceName = document.querySelector('#detail-device-name');
const detailOwner = document.querySelector('#detail-device-owner');
const detailDeviceId = document.querySelector('#device-id');
const onlineTag = document.querySelector('#online-tag');
const requestList = document.querySelector('#request-list');
const requestEmpty = document.querySelector('#request-empty');
const requestCount = document.querySelector('#request-count');
const stopButton = document.querySelector('#stop-button');
const logoutButton = document.querySelector('#logout-button');
const qualitySelect = document.querySelector('#quality-select');
const videoPriority = document.querySelector('#video-priority');
const bitrateLimit = document.querySelector('#bitrate-limit');
const encoderStatus = document.querySelector('#encoder-status');
const audioToggle = document.querySelector('#audio-toggle');
const serverManagerDialog = document.querySelector('#server-manager-dialog');
const localServerForm = document.querySelector('#local-server-form');
const localServerStatus = document.querySelector('#local-server-status');
const localServerAddresses = document.querySelector('#local-server-addresses');
const vpsServerForm = document.querySelector('#vps-server-form');
const vpsServerStatus = document.querySelector('#vps-server-status');
const vpsDeployOutput = document.querySelector('#vps-deploy-output');
const captureDialog = document.querySelector('#capture-dialog');
const captureSelect = document.querySelector('#capture-source');
const captureStatus = document.querySelector('#capture-status');
const captureDialogStatus = document.querySelector('#capture-dialog-status');
const wakeDialog = document.querySelector('#wake-dialog');
const wakeMac = document.querySelector('#wake-mac');
const wakeBroadcast = document.querySelector('#wake-broadcast');
const toolsStatus = document.querySelector('#host-tools-status');
const sendSessionFile = document.querySelector('#send-session-file');
const toolOptions = {
  clipboard: document.querySelector('#allow-clipboard'),
  files: document.querySelector('#allow-files'),
  remoteDisplays: document.querySelector('#allow-displays')
};

let settings;
let chosenSource;
let currentSource;
let switchingSource;
let viewerTools;
let wakeDeviceId;
let mediaStream;
let peerConnection;
let videoSender;
let encoderQueue = Promise.resolve();
let viewerQuality;
let activeViewerId;
let hostIceServers = [];
const pendingRequests = new Map();
let hostSignalQueue;
let pendingCandidates = [];
let localCandidates = [];
let answerSent = false;
let currentDeviceName = 'Gaming PC';
let deviceListRequest = 0;
let startupLogin = false;

initialize();

async function initialize() {
  const { password, ...hostSettings } = await window.reflexHost.getSettings();
  settings = hostSettings;
  settings.wakeTargets ??= {};
  chosenSource = settings.captureDisplaySourceId || '';
  captureStatus.textContent = '默认共享主显示器。';
  for (const [key, checkbox] of Object.entries(toolOptions)) {
    checkbox.checked = settings[{ clipboard: 'allowClipboard', files: 'allowFiles', remoteDisplays: 'allowRemoteDisplays' }[key]] === true;
    checkbox.addEventListener('change', updateToolOptions);
  }
  document.querySelector('#capture-open').addEventListener('click', openCaptureDialog);
  document.querySelector('#capture-close').addEventListener('click', () => captureDialog.close());
  document.querySelector('#capture-form').addEventListener('submit', applyCaptureChoice);
  document.querySelector('#wake-close').addEventListener('click', () => wakeDialog.close());
  document.querySelector('#wake-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void saveWakeChoice({ mac: wakeMac.value, broadcast: wakeBroadcast.value });
  });
  document.querySelector('#wake-remove').addEventListener('click', () => saveWakeChoice(null));
  document.querySelector('#discover-servers').addEventListener('click', discoverServers);
  document.querySelector('#discovered-servers').addEventListener('change', (event) => {
    if (!event.target.value) return;
    serverUrlInput.value = event.target.value;
    passwordInput.value = '';
    usernameInput.focus();
  });
  sendSessionFile.addEventListener('click', async () => {
    const tools = viewerTools;
    if (!tools) return;
    sendSessionFile.disabled = true;
    try {
      const file = await window.reflexHost.chooseSessionFile(activeViewerId);
      if (viewerTools !== tools) return;
      if (file.message) toolsStatus.textContent = file.message;
      if (!file.canceled) await tools.sendFile(new File([file.bytes], file.name));
    } catch {
      if (viewerTools === tools) toolsStatus.textContent = '无法读取所选文件。';
    } finally {
      if (viewerTools === tools) sendSessionFile.disabled = !toolOptions.files.checked;
    }
  });
  const platformName = settings.platform === 'linux' ? 'Linux' : 'Windows';
  serverUrlInput.value = settings.serverUrl || 'http://127.0.0.1:4173';
  deviceNameInput.value = settings.deviceName || 'Gaming PC';
  usernameInput.value = settings.username || '';
  passwordInput.value = password || '';
  for (const field of [serverUrlInput, usernameInput]) {
    field.addEventListener('input', () => { passwordInput.value = ''; });
  }
  keepConsoleVisibleInput.checked = settings.keepConsoleVisible === true;
  autoStartInput.checked = settings.autoStart === true;
  deviceTitle.textContent = settings.deviceName || 'Gaming PC';
  detailDeviceName.textContent = settings.deviceName || 'Gaming PC';
  currentDeviceName = settings.deviceName || 'Gaming PC';
  detailDeviceId.textContent = settings.deviceId || '尚未分配';
  platformLabel.textContent = `${platformName} 主机`;
  audioDescription.textContent = `共享 ${platformName} 系统音频`;
  hostPlatformFooter.textContent = `REFLEX ${platformName.toUpperCase()} CLIENT`;
  loginPlatformLabel.textContent = `${platformName.toUpperCase()} DESKTOP CLIENT`;
  window.reflexHost.onEvent(handleHostEvent);
  loginForm.addEventListener('submit', handleLogin);
  if (settings.autoStart && password) {
    startupLogin = true;
    loginForm.requestSubmit();
  }
  logoutButton.addEventListener('click', () => window.reflexHost.logout());
  document.querySelector('#server-manager-open').addEventListener('click', openServerManager);
  document.querySelector('#server-manager-sidebar-open').addEventListener('click', openServerManager);
  document.querySelector('#server-manager-close').addEventListener('click', () => serverManagerDialog.close());
  serverManagerDialog.addEventListener('click', (event) => {
    if (event.target === serverManagerDialog) serverManagerDialog.close();
  });
  for (const tab of document.querySelectorAll('.server-tab')) {
    tab.addEventListener('click', () => setServerMode(tab.dataset.serverMode));
  }
  for (const button of document.querySelectorAll('[data-server-file]')) {
    button.addEventListener('click', () => selectServerFile(button));
  }
  document.querySelector('#local-server-mode').addEventListener('change', updateLocalMode);
  document.querySelector('#local-server-use').addEventListener('click', () => {
    const address = localServerAddresses.querySelector('code')?.textContent;
    if (!address) return;
    serverUrlInput.value = address;
    passwordInput.value = '';
    serverManagerDialog.close();
    usernameInput.focus();
  });
  document.querySelector('#local-server-stop').addEventListener('click', stopLocalServer);
  localServerForm.addEventListener('submit', startLocalServer);
  vpsServerForm.addEventListener('submit', deployVpsServer);
  stopButton.addEventListener('click', () => endActiveViewer('串流由主机结束。'));
  qualitySelect.addEventListener('change', () => {
    if (peerConnection) endActiveViewer('画质设置已更改，请重新连接。');
  });
  for (const control of [videoPriority, bitrateLimit]) {
    try {
      const saved = localStorage.getItem(control.id);
      if (Array.from(control.options).some((option) => option.value === saved)) control.value = saved;
    } catch {}
    control.addEventListener('change', () => {
      try { localStorage.setItem(control.id, control.value); } catch {}
      void applyEncoderSettings();
    });
  }
  if (settings.username) setStatus('offline');
}

function openServerManager() {
  serverManagerDialog.showModal();
  void refreshLocalServerStatus();
}

function setServerMode(mode) {
  const localMode = mode === 'local';
  document.querySelector('#local-server-panel').hidden = !localMode;
  document.querySelector('#vps-server-panel').hidden = localMode;
  for (const tab of document.querySelectorAll('.server-tab')) {
    const selected = tab.dataset.serverMode === mode;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-pressed', String(selected));
  }
}


async function refreshLocalServerStatus() {
  const status = await window.reflexHost.getServerStatus().catch(() => null);
  if (status) renderLocalServerStatus(status);
  return status;
}

function updateLocalMode() {
  const secure = document.querySelector('#local-server-mode').value === 'https';
  document.querySelector('#local-https-fields').hidden = !secure;
}

function renderLocalServerStatus(status) {
  for (const [id, value] of Object.entries({
    'local-server-port': status.port,
    'local-server-mode': status.https ? 'https' : 'http',
    'local-server-domain': status.domain,
    'local-certificate': status.certificate,
    'local-private-key': status.privateKey,
    'local-turn-urls': status.turnUrls
  })) {
    document.getElementById(id).value = value ?? '';
  }
  updateLocalMode();
  document.querySelector('#local-registration').checked = status.allowRegistration;
  document.querySelector('#local-advertise').checked = status.advertise === true;
  document.querySelector('#local-account-fields').hidden = status.initialized;
  for (const input of document.querySelectorAll('#local-account-fields input')) input.required = !status.initialized;
  document.querySelector('#local-server-fields').disabled = status.running || status.busy;
  document.querySelector('#local-server-start').disabled = status.running || status.busy;
  document.querySelector('#local-server-stop').disabled = !status.running;
  document.querySelector('#local-server-use').hidden = !status.running || document.body.classList.contains('authenticated');
  localServerStatus.textContent = status.running ? '本机服务器正在运行。' : '本机服务器已停止。';
  localServerAddresses.replaceChildren(...status.addresses.map((address) => {
    const item = document.createElement('li');
    const value = document.createElement('code');
    value.textContent = address;
    item.append(value);
    return item;
  }));
}

async function startLocalServer(event) {
  event.preventDefault();
  const startButton = document.querySelector('#local-server-start');
  const fields = document.querySelector('#local-server-fields');
  const password = document.querySelector('#local-admin-password');
  const turnSecret = document.querySelector('#local-turn-secret');
  startButton.disabled = true;
  fields.disabled = true;
  localServerStatus.textContent = '正在启动本机服务器…';
  const result = await window.reflexHost.startLocalServer({
    port: document.querySelector('#local-server-port').value,
    username: document.querySelector('#local-admin-username').value,
    password: password.value,
    allowRegistration: document.querySelector('#local-registration').checked,
    advertise: document.querySelector('#local-advertise').checked,
    https: document.querySelector('#local-server-mode').value === 'https',
    domain: document.querySelector('#local-server-domain').value,
    certificate: document.querySelector('#local-certificate').value,
    privateKey: document.querySelector('#local-private-key').value,
    turnUrls: document.querySelector('#local-turn-urls').value,
    turnSecret: turnSecret.value
  }).catch(() => ({ ok: false, message: '无法启动本机服务器。' }));
  if (!result.ok) {
    startButton.disabled = false;
    fields.disabled = false;
    localServerStatus.textContent = result.message;
    return;
  }
  password.value = '';
  turnSecret.value = '';
  renderLocalServerStatus(result);
  if (!document.body.classList.contains('authenticated') && result.initialAdmin) {
    serverUrlInput.value = result.addresses[0];
    usernameInput.value = result.username;
    passwordInput.value = result.password;
    serverManagerDialog.close();
    passwordInput.focus();
  } else if (result.initialized) {
    localServerStatus.textContent = '服务已启动，请使用首次设置的管理员账号登录。';
  }
}

async function stopLocalServer() {
  const button = document.querySelector('#local-server-stop');
  button.disabled = true;
  const result = await window.reflexHost.stopLocalServer().catch(() => ({ ok: false }));
  await refreshLocalServerStatus();
  if (!result.ok) localServerStatus.textContent = '无法停止本机服务器。';
}

async function discoverServers(event) {
  const button = event.currentTarget;
  const select = document.querySelector('#discovered-servers');
  const status = document.querySelector('#discovery-status');
  button.disabled = true;
  status.textContent = '正在搜索…';
  const servers = await window.reflexHost.discoverServers().catch(() => []);
  button.disabled = false;
  select.replaceChildren(new Option('选择服务器', ''), ...servers.map(({ name, url }) => new Option(`${name} · ${url}`, url)));
  select.hidden = servers.length === 0;
  status.textContent = servers.length ? '请选择要连接的服务器。' : '未发现正在广播的 Reflex 服务器。';
}

async function saveWakeChoice(options) {
  const deviceId = wakeDeviceId;
  const result = await window.reflexHost.configureWake(deviceId, options).catch(() => ({ ok: false }));
  if (!result.ok) {
    document.querySelector('#wake-status').textContent = result.message || '无法保存唤醒设置。';
    return;
  }
  if (result.target) settings.wakeTargets[deviceId] = result.target;
  else delete settings.wakeTargets[deviceId];
  if (wakeDialog.open && wakeDeviceId === deviceId) wakeDialog.close();
  void refreshDeviceList();
}

async function openCaptureDialog() {
  captureSelect.replaceChildren();
  captureDialogStatus.textContent = '正在读取采集来源…';
  captureDialog.showModal();
  try {
    const sources = await window.reflexHost.listDisplaySources();
    captureSelect.replaceChildren(...sources.map((source) =>
      new Option(`${source.kind === 'window' ? '窗口' : '显示器'} · ${source.name}`, source.id)));
    const selection = currentSource?.sourceId || chosenSource;
    if (sources.some((source) => source.id === selection)) captureSelect.value = selection;
    captureDialogStatus.textContent = sources.length ? '' : '当前没有可用的采集来源。';
  } catch {
    captureDialogStatus.textContent = '无法获取采集来源。';
  }
}

async function applyCaptureChoice(event) {
  event.preventDefault();
  const sourceId = captureSelect.value;
  if (!sourceId || switchingSource) return;
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  try {
    const result = activeViewerId
      ? await switchCapture(sourceId, true)
      : await window.reflexHost.setCaptureDisplay(sourceId, undefined, true);
    if (!result.ok) throw new Error('所选来源暂时不可用。');
    chosenSource = sourceId;
    captureStatus.textContent = captureSelect.selectedOptions[0]?.textContent || '采集来源已更新。';
    captureDialog.close();
  } catch (error) {
    captureDialogStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function updateToolOptions() {
  const options = Object.fromEntries(Object.entries(toolOptions).map(([key, field]) => [key, field.checked]));
  try {
    await window.reflexHost.setSessionTools(options);
    sendSessionFile.disabled = !viewerTools || !options.files;
    await viewerTools?.announce();
  } catch {
    toolsStatus.textContent = '无法保存会话工具设置。';
  }
}

async function selectServerFile(button) {
  const result = await window.reflexHost.chooseServerFile(button.dataset.serverFile).catch(() => ({ canceled: true }));
  if (!result.canceled) document.getElementById(button.dataset.fileField).value = result.path;
}

async function deployVpsServer(event) {
  event.preventDefault();
  const button = document.querySelector('#vps-deploy-button');
  button.disabled = true;
  vpsServerStatus.textContent = '正在通过 SSH 连接 VPS…';
  vpsDeployOutput.textContent = '';
  const result = await window.reflexHost.deployVps({
    host: document.querySelector('#vps-host').value,
    sshUsername: document.querySelector('#vps-ssh-username').value,
    sshPort: document.querySelector('#vps-ssh-port').value,
    keyFile: document.querySelector('#vps-key-file').value,
    reflexDomain: document.querySelector('#vps-reflex-domain').value,
    turnDomain: document.querySelector('#vps-turn-domain').value,
    adminUsername: document.querySelector('#vps-admin-username').value,
    adminPassword: document.querySelector('#vps-admin-password').value,
    ipv6: document.querySelector('#vps-ipv6').checked
  }).catch(() => ({ ok: false, message: '无法完成 VPS 部署。' }));
  document.querySelector('#vps-admin-password').value = '';
  button.disabled = false;
  vpsServerStatus.textContent = result.ok ? `部署完成：${result.url}` : result.message || 'VPS 部署失败。';
}

async function handleLogin(event) {
  event.preventDefault();
  loginError.textContent = '';
  setLoginLoading(true);
  const result = await window.reflexHost.login({
    serverUrl: serverUrlInput.value,
    deviceName: deviceNameInput.value,
    username: usernameInput.value,
    password: passwordInput.value,
    keepConsoleVisible: keepConsoleVisibleInput.checked,
    autoStart: autoStartInput.checked
  });
  setLoginLoading(false);
  if (!result.ok) {
    loginError.textContent = result.message;
    if (startupLogin) {
      startupLogin = false;
      void window.reflexHost.showWindow();
    }
    return;
  }
  startupLogin = false;
  document.body.classList.add('authenticated');
  sidebarAccount.textContent = result.username;
  detailOwner.textContent = `账户 · ${result.username}`;
  deviceTitle.textContent = deviceNameInput.value.trim();
  detailDeviceName.textContent = deviceNameInput.value.trim();
  currentDeviceName = deviceNameInput.value.trim();
  passwordInput.value = '';
  passwordStorageNote.hidden = result.passwordSaved;
  autoStartInput.checked = result.autoStart === true;
  if (result.autoStartMessage) {
    sidebarViewerError.textContent = result.autoStartMessage;
    sidebarViewerError.hidden = false;
  }
  sidebarAccount.textContent = result.username;
  detailOwner.textContent = `账户 · ${result.username}`;
  setStatus('registering');
}

async function refreshDeviceList() {
  const request = ++deviceListRequest;
  const result = await window.reflexHost.getDevices();
  if (request !== deviceListRequest) return;
  if (!result.ok) {
    sidebarDevicesState.hidden = false;
    sidebarDevicesState.textContent = '暂时无法读取设备列表';
    return;
  }
  const devices = result.devices.sort((first, second) => Number(second.status === 'online') - Number(first.status === 'online'));
  sidebarDevicesState.hidden = devices.length > 0;
  sidebarDevicesState.textContent = '暂无设备';
  sidebarDevices.replaceChildren(...devices.map((device) => {
    const row = document.createElement('li');
    const status = document.createElement('span');
    status.className = device.status === 'online' ? 'state-dot online' : 'state-dot';
    const body = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = device.name;
    name.title = device.name;
    const details = document.createElement('small');
    const platform = device.platform === 'linux' ? 'Linux' : 'Windows';
    const presence = device.status === 'online' ? '在线' : '离线';
    const label = device.id === settings.deviceId ? ' · 本机' : '';
    details.textContent = platform + ' · ' + presence + label;
    body.append(name, details);
    row.append(status, body);
    if (device.id !== settings.deviceId) {
      const wake = document.createElement('button');
      wake.type = 'button';
      wake.className = 'sidebar-connect';
      wake.textContent = '设置';
      wake.setAttribute('aria-label', `设置 ${device.name} 的网络唤醒`);
      wake.addEventListener('click', () => {
        wakeDeviceId = device.id;
        const target = Object.hasOwn(settings.wakeTargets, device.id) && settings.wakeTargets[device.id];
        wakeMac.value = target?.mac || '';
        wakeBroadcast.value = target?.broadcast || '255.255.255.255';
        document.querySelector('#wake-status').textContent = device.name;
        wakeDialog.showModal();
      });
      if (device.status === 'offline' && Object.hasOwn(settings.wakeTargets, device.id)) {
        const send = document.createElement('button');
        send.type = 'button';
        send.className = 'sidebar-connect';
        send.textContent = '唤醒';
        send.setAttribute('aria-label', `唤醒 ${device.name}`);
        send.addEventListener('click', async () => {
          const result = await window.reflexHost.wakeDevice(device.id).catch(() => ({ ok: false }));
          sidebarViewerError.textContent = result.ok ? '已发送唤醒包，等待设备上线。' : result.message || '无法发送唤醒包。';
          sidebarViewerError.hidden = false;
        });
        row.append(send);
      }
      row.append(wake);
    }
    if (device.id !== settings.deviceId && device.status === 'online') {
      const connect = document.createElement('button');
      connect.type = 'button';
      connect.className = 'sidebar-connect';
      connect.textContent = '连接';
      connect.setAttribute('aria-label', '连接 ' + device.name);
      connect.addEventListener('click', async () => {
        connect.disabled = true;
        sidebarViewerError.hidden = true;
        const result = await window.reflexHost.openViewer(device.id).catch(() => ({ ok: false }));
        connect.disabled = false;
        if (!result.ok) {
          sidebarViewerError.textContent = result.message || '无法打开远程桌面。';
          sidebarViewerError.hidden = false;
        }
      });
      row.append(connect);
    }
    return row;
  }));
}

function handleHostEvent(message) {
  if (message.type === 'host:auto-start') {
    autoStartInput.checked = message.enabled === true;
    return;
  }
  if (message.type === 'host:local-server-stopped') {
    void refreshLocalServerStatus();
    return;
  }
  if (message.type === 'host:vps-deploy-output') {
    vpsDeployOutput.textContent = (vpsDeployOutput.textContent + message.message).slice(-12000);
    vpsDeployOutput.scrollTop = vpsDeployOutput.scrollHeight;
    return;
  }
  if (message.type === 'host:online') {
    hostIceServers = message.iceServers || [];
    sidebarAccount.textContent = message.device.owner;
    void refreshDeviceList();
    currentDeviceName = message.device.name;
    deviceTitle.textContent = currentDeviceName;
    hostDeviceName.textContent = currentDeviceName;
    detailDeviceName.textContent = currentDeviceName;
    detailOwner.textContent = `账户 · ${message.device.owner}`;
    detailDeviceId.textContent = message.device.id;
    onlineTag.textContent = '在线';
    onlineTag.classList.add('online');
    setStatus('online');
    previewTitle.textContent = '桌面尚未发布';
    previewMessage.textContent = '主机在线，等待第一位观看者。';
    return;
  }
  if (message.type === 'host:signaling') {
    setStatus(message.state);
    if (message.state === 'reconnecting' || message.state === 'offline') {
      ++deviceListRequest;
      sidebarDevices.replaceChildren();
      sidebarViewerError.hidden = true;
      sidebarDevicesState.hidden = false;
      sidebarDevicesState.textContent = '正在连接服务器…';
    }
    return;
  }
  if (message.type === 'host:devices-changed') {
    void refreshDeviceList();
    return;
  }
  if (message.type === 'host:viewer-request') {
    if (activeViewerId || pendingRequests.size > 0) {
      window.reflexHost.respondToViewer(message.viewerId, false);
      return;
    }
    addViewerRequest(message);
    return;
  }
  if (message.type === 'host:viewer-accepted') {
    activeViewerId = message.viewerId;
    removeViewerRequest(message.viewerId);
    stopButton.hidden = false;
    previewStatus.textContent = '正在串流';
    previewDot.classList.add('online');
    previewTitle.textContent = '正在发布桌面';
    previewMessage.textContent = '正在建立媒体链路。';
    const { viewerId } = message;
    hostSignalQueue = startPublishing(viewerId, message.iceServers ?? hostIceServers).catch((error) => {
      if (activeViewerId === viewerId) showHostError(`无法启动桌面采集：${error?.message || '未知错误'}`);
    });
    return;
  }
  if (message.type === 'host:signal') {
    const { viewerId, payload } = message;
    if (activeViewerId === viewerId && hostSignalQueue) {
      hostSignalQueue = hostSignalQueue.then(() => {
        if (activeViewerId === viewerId) return handleSignal(viewerId, payload);
      }).catch((error) => {
        if (activeViewerId === viewerId) showHostError(`媒体协商失败：${error?.message || '未知错误'}`);
      });
    }
    return;
  }
  if (message.type === 'host:viewer-cancelled') {
    removeViewerRequest(message.viewerId);
    return;
  }
  if (message.type === 'host:viewer-ended') {
    for (const viewerId of pendingRequests.keys()) removeViewerRequest(viewerId);
    endActiveViewer(message.message || '观看者已断开。', false);
    return;
  }
  if (message.type === 'host:error') showHostError(message.message);
  if (message.type === 'host:signed-out') {
    document.body.classList.remove('authenticated');
    endActiveViewer('', false);
    for (const viewerId of pendingRequests.keys()) removeViewerRequest(viewerId);
    void window.reflexHost.getSettings().then(({ password, username, serverUrl }) => {
      if (usernameInput.value.trim() === username && serverUrlInput.value.trim().replace(/\/$/, '') === serverUrl) {
        passwordInput.value = password || '';
      }
    });
  }
}

function addViewerRequest(message) {
  pendingRequests.set(message.viewerId, message);
  requestEmpty.hidden = true;
  requestCount.textContent = String(pendingRequests.size);
  const item = document.createElement('div');
  item.className = 'request-item';
  item.dataset.viewerId = message.viewerId;
  const top = document.createElement('div');
  top.className = 'request-item-top';
  const name = document.createElement('strong');
  name.textContent = message.viewerName;
  const time = document.createElement('span');
  time.textContent = '刚刚';
  time.style.color = '#777c89';
  time.style.fontSize = '8px';
  top.append(name, time);
  const detail = document.createElement('small');
  detail.textContent = '请求控制这台主机的桌面';
  const actions = document.createElement('div');
  actions.className = 'request-actions';
  const approve = document.createElement('button');
  approve.className = 'approve-button';
  approve.textContent = '允许';
  approve.addEventListener('click', () => respondToViewer(message.viewerId, true));
  const reject = document.createElement('button');
  reject.className = 'reject-button';
  reject.textContent = '拒绝';
  reject.addEventListener('click', () => respondToViewer(message.viewerId, false));
  actions.append(approve, reject);
  item.append(top, detail, actions);
  requestList.append(item);
}

function respondToViewer(viewerId, accept) {
  window.reflexHost.respondToViewer(viewerId, accept);
  removeViewerRequest(viewerId);
  if (!accept) {
    showHostError('观看请求已拒绝。');
    return;
  }
  activeViewerId = viewerId;
  previewTitle.textContent = '主机已批准';
  previewMessage.textContent = '等待 WebRTC 媒体协商。';
}

function removeViewerRequest(viewerId) {
  pendingRequests.delete(viewerId);
  requestList.querySelector(`[data-viewer-id="${CSS.escape(viewerId)}"]`)?.remove();
  requestCount.textContent = String(pendingRequests.size);
  requestEmpty.hidden = pendingRequests.size !== 0;
}

async function openDesktopStream(source, withAudio) {
  const [, qualityHeight, qualityFrameRate] = qualitySelect.value.match(/(\d+)p(\d+)/);
  const height = Number(qualityHeight);
  const width = Math.round(height * 16 / 9);
  const frameRate = Number(qualityFrameRate);
  const { sourceId, displaySize } = source;
  const portrait = displaySize && displaySize.height > displaySize.width;
  window.reflexHost.debugLog(`Desktop capture source selected.`);
  const audio = withAudio
    ? { mandatory: { chromeMediaSource: 'desktop' } }
    : false;
  const constraints = {
    audio,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
        maxWidth: portrait ? height : width,
        maxHeight: portrait ? width : height,
        maxFrameRate: frameRate
      }
    }
  };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (error) {
    window.reflexHost.debugLog(`Desktop capture failed with system audio. ${JSON.stringify({ name: error?.name, message: error?.message, constraint: error?.constraint })}`);
    if (settings.platform !== 'linux' && !audio) throw error;
    if (audio) window.reflexHost.debugLog(`Linux desktop audio capture is unavailable. ${error?.message || ''}`);
    const fallbackFrameRate = settings.platform === 'linux' ? Math.min(frameRate, 30) : frameRate;
    const linuxVideoConstraints = {
      ...constraints.video,
      mandatory: {
        ...constraints.video.mandatory,
        maxFrameRate: fallbackFrameRate
      }
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        ...constraints,
        audio: false,
        video: linuxVideoConstraints
      });
    } catch (videoError) {
      window.reflexHost.debugLog(`Linux desktop video capture failed. ${JSON.stringify({ name: videoError?.name, message: videoError?.message, constraint: videoError?.constraint })}`);
      throw videoError;
    }
    if (audio) previewMessage.textContent = `当前为视频串流，帧率上限为 ${fallbackFrameRate} FPS。`;
  }
  return stream;
}

async function startPublishing(viewerId, iceServers) {
  window.reflexHost.debugLog(`Viewer ${viewerId} entered desktop publish.`);
  if (activeViewerId !== viewerId) return;
  closePeerConnection();
  const source = await window.reflexHost.getDisplaySource(chosenSource);
  const stream = await openDesktopStream(source, audioToggle.checked && source.kind !== 'window');
  window.reflexHost.debugLog(`Desktop capture opened with ${stream.getTracks().length} track(s).`);
  const selection = activeViewerId === viewerId && await window.reflexHost.setCaptureDisplay(source.sourceId, viewerId, false);
  if (activeViewerId !== viewerId || !selection?.ok) {
    for (const track of stream.getTracks()) track.stop();
    if (activeViewerId === viewerId) throw new Error('无法确认所选采集来源。');
    return;
  }
  currentSource = { ...source, controllable: selection.controllable };
  mediaStream = stream;
  monitorCapture(stream.getVideoTracks()[0], viewerId);
  hostPreview.srcObject = mediaStream;
  hostPreview.play().catch(() => {});
  hostPreview.onresize = () => {
    document.querySelector('#host-resolution').textContent = `${hostPreview.videoWidth}×${hostPreview.videoHeight}`;
  };
  document.querySelector('.preview-card').classList.add('has-video');
  previewStatus.textContent = '正在串流';
  previewDot.classList.add('online');

  const connection = new RTCPeerConnection({ iceServers });
  peerConnection = connection;
  connection.addEventListener('datachannel', (event) => {
    if (event.channel.label === 'reflex-stream-quality') {
      bindQualityControl(event.channel, connection);
      return;
    }
    if (event.channel.label === 'reflex-session-tools') {
      bindViewerTools(event.channel, connection, viewerId);
      return;
    }
    if (!['reflex-input-motion', 'reflex-input-actions'].includes(event.channel.label)) return;
    event.channel.onmessage = (message) => {
      if (peerConnection !== connection || !currentSource?.controllable || typeof message.data !== 'string' || message.data.length > 2048) return;
      try { window.reflexHost.injectInput({ ...JSON.parse(message.data), viewerId }); } catch {}
    };
  });
  connection.addEventListener('icecandidate', (event) => {
    if (peerConnection !== connection || !event.candidate) return;
    const candidate = event.candidate.toJSON();
    if (answerSent) window.reflexHost.sendSignal(viewerId, { kind: 'candidate', candidate });
    else localCandidates.push(candidate);
  });
  connection.addEventListener('connectionstatechange', () => window.reflexHost.debugLog(`WebRTC state ${connection.connectionState}.`));
  connection.addEventListener('iceconnectionstatechange', () => window.reflexHost.debugLog(`ICE state ${connection.iceConnectionState}.`));
  connection.addEventListener('connectionstatechange', () => {
    if (peerConnection !== connection) return;
    if (connection.connectionState === 'connected') {
      previewTitle.textContent = '桌面正在串流';
      previewMessage.textContent = currentSource?.controllable ? '观看者已连接，可以控制这台主机。' : '观看者已连接，当前采集来源仅观看。';
    }
    if (['failed', 'closed'].includes(connection.connectionState)) {
      endActiveViewer('媒体链路已断开。', true, true);
      return;
    }
    if (connection.connectionState === 'disconnected') {
      setTimeout(() => {
        if (peerConnection === connection && connection.connectionState === 'disconnected') endActiveViewer('媒体链路已断开。', true, true);
      }, 5000);
    }
  });
  const statsTimer = setInterval(async () => {
    if (activeViewerId !== viewerId || peerConnection !== connection) {
      clearInterval(statsTimer);
      return;
    }
    const reports = await connection.getStats().catch(() => null);
    if (!reports) return;
    for (const report of reports.values()) {
      if (report.type === 'outbound-rtp' && report.kind === 'video' && report.framesPerSecond != null) {
        document.querySelector('#host-fps').textContent = `${Math.round(report.framesPerSecond)} FPS`;
      }
    }
  }, 1200);
}

function monitorCapture(track, viewerId) {
  track.addEventListener('ended', () => {
    if (activeViewerId !== viewerId || mediaStream?.getVideoTracks()[0] !== track) return;
    if (chosenSource === currentSource?.sourceId && currentSource.kind === 'window') chosenSource = '';
    endActiveViewer('桌面采集已停止。');
  }, { once: true });
}

async function switchCapture(sourceId, persist) {
  const connection = peerConnection;
  const sender = videoSender;
  const viewerId = activeViewerId;
  const previous = sender?.track;
  if (!connection || !previous || switchingSource) return { ok: false };
  const operation = {};
  switchingSource = operation;
  const stillActive = () => peerConnection === connection && activeViewerId === viewerId && videoSender === sender;
  let nextTrack;
  try {
    const source = await window.reflexHost.getDisplaySource(sourceId);
    if (!persist && (source.kind !== 'screen' || !toolOptions.remoteDisplays.checked || currentSource?.kind !== 'screen')) return { ok: false };
    const next = await openDesktopStream(source, false);
    [nextTrack] = next.getVideoTracks();
    if (!nextTrack || !stillActive() || (!persist && !toolOptions.remoteDisplays.checked)) return { ok: false };
    nextTrack.contentHint = videoPriority.value;
    await sender.replaceTrack(nextTrack);
    if (!stillActive()) return { ok: false };
    const mapped = await window.reflexHost.setCaptureDisplay(sourceId, viewerId, persist);
    if (!stillActive()) return { ok: false };
    if (!mapped.ok) throw new Error('无法确认所选采集来源。');
    currentSource = { ...source, controllable: mapped.controllable };
    mediaStream.removeTrack(previous);
    mediaStream.addTrack(nextTrack);
    for (const audio of mediaStream.getAudioTracks()) audio.enabled = source.kind === 'screen' && audioToggle.checked;
    hostPreview.srcObject = mediaStream;
    previous.stop();
    monitorCapture(nextTrack, viewerId);
    nextTrack = undefined;
    previewMessage.textContent = mapped.controllable ? '观看者已连接，可以控制这台主机。' : '当前采集来源仅观看。';
    await applyEncoderSettings();
    await viewerTools?.announce();
    return { ok: true };
  } catch {
    if (stillActive() && sender.track === nextTrack) {
      await sender.replaceTrack(previous).catch(() => endActiveViewer('无法恢复采集来源。'));
    }
    return { ok: false };
  } finally {
    nextTrack?.stop();
    if (switchingSource === operation) switchingSource = undefined;
  }
}

function bindViewerTools(channel, connection, viewerId) {
  if (viewerTools || typeof window.bindSessionFiles !== 'function') {
    channel.close();
    return;
  }
  const isCurrent = () => viewerTools === tools && peerConnection === connection && activeViewerId === viewerId && channel.readyState === 'open';
  let announceRevision = 0;
  const tools = window.bindSessionFiles(channel, {
    isEnabled: () => isCurrent() && toolOptions.files.checked,
    onStatus: (status) => { if (isCurrent()) toolsStatus.textContent = status; },
    onFile: async (name, blob) => {
      if (!isCurrent()) return false;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const result = await window.reflexHost.saveReceivedFile(viewerId, name, bytes);
      if (isCurrent()) toolsStatus.textContent = result.ok ? '文件已保存。' : '文件未保存。';
      return result.ok;
    },
    onMessage: async (message) => {
      if (!isCurrent()) return;
      if (message?.type === 'tools:get') {
        await tools.announce();
      } else if (message?.type === 'capture:set' && typeof message.sourceId === 'string' && toolOptions.remoteDisplays.checked &&
          currentSource?.kind === 'screen' && tools.remoteSources.has(message.sourceId)) {
        const result = await switchCapture(message.sourceId, false);
        if (isCurrent()) tools.send({ type: 'tools:status', text: result.ok ? '已切换显示器。' : '无法切换显示器。' });
      } else if (message?.type === 'clipboard:get' && toolOptions.clipboard.checked) {
        const result = await window.reflexHost.readClipboard(viewerId);
        if (isCurrent() && result.ok) tools.send({ type: 'clipboard:text', text: result.text });
      } else if (message?.type === 'clipboard:set' && toolOptions.clipboard.checked) {
        const result = await window.reflexHost.writeClipboard(viewerId, message.text);
        if (isCurrent()) tools.send({ type: 'tools:status', text: result.ok ? '已写入主机剪贴板。' : '无法写入主机剪贴板。' });
      }
    }
  });
  tools.remoteSources = new Set();
  tools.announce = async () => {
    if (!isCurrent()) return;
    const revision = ++announceRevision;
    tools.send({ type: 'tools:ready', clipboard: toolOptions.clipboard.checked, files: toolOptions.files.checked });
    const sources = toolOptions.remoteDisplays.checked && currentSource?.kind === 'screen'
      ? (await window.reflexHost.listDisplaySources().catch(() => [])).filter((source) => source.kind === 'screen')
      : [];
    if (!isCurrent() || revision !== announceRevision) return;
    tools.remoteSources = new Set(sources.map((source) => source.id));
    tools.send({ type: 'capture:list', sources, selected: currentSource?.sourceId, controllable: currentSource?.controllable });
  };
  viewerTools = tools;
  const ready = () => {
    if (!isCurrent()) return;
    sendSessionFile.disabled = !toolOptions.files.checked;
    void tools.announce();
  };
  channel.addEventListener('open', ready, { once: true });
  channel.addEventListener('close', () => {
    if (viewerTools !== tools) return;
    viewerTools = undefined;
    sendSessionFile.disabled = true;
  });
  ready();
}

async function handleSignal(viewerId, payload) {
  const connection = peerConnection;
  if (!connection || !payload) return;
  if (payload.kind === 'offer' && !connection.remoteDescription) {
    await connection.setRemoteDescription(payload.sdp);
    if (activeViewerId !== viewerId || peerConnection !== connection) return;
    const candidates = pendingCandidates;
    pendingCandidates = [];
    for (const candidate of candidates) await connection.addIceCandidate(candidate);
    if (peerConnection !== connection) return;
    let sender;
    for (const track of mediaStream.getTracks()) {
      if (track.kind === 'video') track.contentHint = videoPriority.value;
      const trackSender = connection.addTrack(track, mediaStream);
      if (track.kind === 'video') sender = trackSender;
    }
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);
    if (peerConnection !== connection) return;
    videoSender = sender;
    await applyEncoderSettings();
    if (peerConnection !== connection) return;
    window.reflexHost.sendSignal(viewerId, { kind: 'answer', sdp: connection.localDescription.toJSON() });
    window.reflexHost.debugLog('WebRTC answer sent.');
    answerSent = true;
    for (const candidate of localCandidates) window.reflexHost.sendSignal(viewerId, { kind: 'candidate', candidate });
    localCandidates = [];
  } else if (payload.kind === 'candidate' && payload.candidate) {
    if (connection.remoteDescription) await connection.addIceCandidate(payload.candidate);
    else pendingCandidates.push(payload.candidate);
  }
}

function bindQualityControl(channel, connection) {
  const send = (message) => {
    if (peerConnection === connection && channel.readyState === 'open') channel.send(JSON.stringify(message));
  };
  channel.addEventListener('open', () => send({ type: 'ready' }), { once: true });
  if (channel.readyState === 'open') send({ type: 'ready' });
  let applying = false;
  channel.addEventListener('message', async (event) => {
    if (applying || peerConnection !== connection || typeof event.data !== 'string' || event.data.length > 256) return;
    let request;
    try { request = JSON.parse(event.data); } catch { return; }
    if (request?.type !== 'set' || !Number.isSafeInteger(request.id)) return;
    const { id, height, fps, mbps } = request;
    if (![0, 480, 720, 1080].includes(height) || ![0, 24, 30, 60].includes(fps) ||
        ![0, 1, 3, 6, 10, 16, 25].includes(mbps)) {
      send({ type: 'result', id, ok: false });
      return;
    }
    applying = true;
    try {
      const ok = await applyEncoderSettings({ height, fps, mbps });
      send({ type: 'result', id, ok });
    } finally {
      applying = false;
    }
  });
}

function applyEncoderSettings(requestedQuality) {
  const sender = videoSender;
  if (!sender) return Promise.resolve(false);
  encoderQueue = encoderQueue.then(async () => {
    if (videoSender !== sender) return false;
    const quality = requestedQuality ?? viewerQuality;
    const parameters = sender.getParameters();
    const [encoding] = parameters.encodings;
    if (!encoding) throw new Error('No video encoding was negotiated.');
    sender.track.contentHint = videoPriority.value;
    parameters.degradationPreference = videoPriority.value === 'motion' ? 'maintain-framerate' : 'maintain-resolution';
    const limit = Math.min(Number(bitrateLimit.value) || Infinity, quality?.mbps || Infinity);
    if (Number.isFinite(limit)) encoding.maxBitrate = limit * 1_000_000;
    else delete encoding.maxBitrate;
    if (quality?.fps) encoding.maxFramerate = quality.fps;
    else delete encoding.maxFramerate;
    if (quality?.height) {
      const settings = sender.track.getSettings();
      const width = settings.width || hostPreview.videoWidth;
      const height = settings.height || hostPreview.videoHeight;
      if (!width || !height) throw new Error('Desktop capture dimensions are unavailable.');
      encoding.scaleResolutionDownBy = Math.max(1, Math.min(width, height) / quality.height,
        Math.max(width, height) / Math.round(quality.height * 16 / 9));
    } else if (viewerQuality?.height) {
      encoding.scaleResolutionDownBy = 1;
    }
    await sender.setParameters(parameters);
    if (videoSender !== sender) return false;
    if (requestedQuality) viewerQuality = requestedQuality;
    encoderStatus.hidden = true;
    return true;
  }).catch((error) => {
    if (videoSender !== sender) return false;
    encoderStatus.textContent = '当前串流无法应用所选编码设置。';
    encoderStatus.hidden = false;
    window.reflexHost.debugLog(`Unable to apply video encoder settings. ${error.message}`);
    return false;
  });
  return encoderQueue;
}

function endActiveViewer(message, notify = true, interrupted = false) {
  window.reflexHost.debugLog(`Viewer session ended. ${message}`);
  const viewerId = activeViewerId;
  if (notify && viewerId) window.reflexHost.endViewer(viewerId, interrupted);
  activeViewerId = undefined;
  closePeerConnection();
  stopButton.hidden = true;
  previewStatus.textContent = '等待连接';
  previewDot.classList.remove('online');
  previewDot.classList.remove('online');
  previewTitle.textContent = '桌面尚未发布';
  previewMessage.textContent = message || '设备在线，等待第一位观看者。';
  document.querySelector('.preview-card').classList.remove('has-video');
}

function closePeerConnection() {
  pendingCandidates = [];
  localCandidates = [];
  answerSent = false;
  hostSignalQueue = undefined;
  videoSender = undefined;
  viewerQuality = undefined;
  encoderQueue = Promise.resolve();
  encoderStatus.hidden = true;
  const previousConnection = peerConnection;
  peerConnection = undefined;
  viewerTools = undefined;
  currentSource = undefined;
  switchingSource = undefined;
  sendSessionFile.disabled = true;
  toolsStatus.textContent = '';
  hostPreview.onresize = null;
  previousConnection?.close();
  for (const track of mediaStream?.getTracks() ?? []) track.stop();
  mediaStream = undefined;
  hostPreview.srcObject = null;
  document.querySelector('#host-resolution').textContent = '—';
  document.querySelector('#host-fps').textContent = '— FPS';
}

function showHostError(message) {
  window.reflexHost.debugLog(`Host error. ${message}`);
  if (activeViewerId) {
    endActiveViewer(message);
    setStatus('online');
    return;
  }
  previewTitle.textContent = '主机端错误';
  previewMessage.textContent = message;
  setStatus('error');
}

function setStatus(state) {
  const labels = { online: '在线', registering: '连接中', offline: '离线', error: '连接异常' };
  const online = state === 'online';
  const label = labels[state] || '离线';
  sidebarText.textContent = label;
  topStatusText.textContent = label;
  hostDeviceName.textContent = online ? currentDeviceName : label;
  sidebarDot.classList.toggle('online', online);
  topStatusDot.classList.toggle('online', online);
  document.querySelector('.connection-badge').classList.toggle('online', online);
  if (online) {
    onlineTag.textContent = '在线';
    onlineTag.classList.add('online');
  } else if (state === 'offline') {
    onlineTag.textContent = '离线';
    onlineTag.classList.remove('online');
  }
}

function setLoginLoading(loading) {
  loginButton.disabled = loading;
  loginButton.classList.toggle('loading', loading);
  loginButton.querySelector('span:last-of-type').textContent = loading ? '正在登录…' : '登录并上线';
}
