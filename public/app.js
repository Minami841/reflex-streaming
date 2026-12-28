const loginForm = document.querySelector('#login-form');
const loginError = document.querySelector('#login-error');
const loginButton = document.querySelector('#login-button');
const authModeButton = document.querySelector('#auth-mode-button');
const deviceList = document.querySelector('#device-list');
const deviceError = document.querySelector('#connect-error');
const refreshDevicesButton = document.querySelector('#refresh-devices');
const disconnectButton = document.querySelector('#disconnect-button');
const connectedDevice = document.querySelector('#connected-device');
const serverStatusLabel = document.querySelector('#server-status-label');
const accountName = document.querySelector('#account-name');
const logoutButton = document.querySelector('#logout-button');
const streamStage = document.querySelector('#stream-stage');
const video = document.querySelector('#remote-video');
const localPointer = document.querySelector('#local-pointer');
const stageTitle = document.querySelector('#stage-title');
const stageMessage = document.querySelector('#stage-message');
const connectionState = document.querySelector('#connection-state');
const pathLabel = document.querySelector('#path-label');
const desktopDeviceId = new URLSearchParams(location.search).get('device');
const resolutionMetric = document.querySelector('#resolution-metric');
const fpsMetric = document.querySelector('#fps-metric');
const bitrateMetric = document.querySelector('#bitrate-metric');
const latencyMetric = document.querySelector('#latency-metric');
const routeMetric = document.querySelector('#route-metric');
const qualityDialog = document.querySelector('#quality-dialog');
const qualityForm = document.querySelector('#quality-form');
const qualityStatus = document.querySelector('#quality-status');
const qualityApply = document.querySelector('#quality-apply');
const guideDialog = document.querySelector('#guide');
const qualityPreferenceKey = 'reflex-viewer-quality';
const toolsDialog = document.querySelector('#session-tools');
const toolsStatus = document.querySelector('#session-tools-status');
const diagnostics = document.querySelector('#stream-diagnostics');
const sourceSelect = document.querySelector('#remote-source');
const switchSource = document.querySelector('#switch-source');
const clipboardText = document.querySelector('#remote-clipboard');
const clipboardSend = document.querySelector('#clipboard-send');
const clipboardGet = document.querySelector('#clipboard-get');
const fileInput = document.querySelector('#viewer-file');
const fileLink = document.querySelector('#incoming-file');

let socket;
let peerConnection;
let inputMotion;
let inputActions;
let inputAllowed = true;
let activeKeys = new Set();
const activeButtons = new Set();
let localPointerPosition;
let activePointerId;
let pointerInputSequence = 0;
let gamepadSnapshot = '';
let gamepadFrame = 0;
let statsTimer;
let deviceRefreshTimer;
let connectionTimer;
let hostId;
let pendingCandidates = [];
let selectedDevice;
let registrationEnabled = false;
let accountMode = 'login';
let pendingDeviceId = desktopDeviceId;
let qualityChannel;
let qualitySupported = false;
let qualityTimer;
let qualityRequestId = 0;
let pendingQualityId;
let toolsChannel;
let sessionFiles;
let fileUrl;
let reconnectTimer;
let reconnectAttempts = 0;
let rejoinAllowed = false;
let disconnectTimer;
let streamFailure = '';

function loadQuality(deviceId) {
  let preferences;
  try {
    preferences = JSON.parse(localStorage.getItem(qualityPreferenceKey + ':' + deviceId) ??
      localStorage.getItem(qualityPreferenceKey));
  } catch {}
  for (const select of qualityForm.querySelectorAll('select')) {
    const value = String(preferences?.[select.name] ?? 0);
    select.value = [...select.options].some((option) => option.value === value) ? value : '0';
  }
  return readQualityPreferences();
}
let qualityPreferences = loadQuality('');
qualityStatus.textContent = '可在连接前保存偏好。';

if (desktopDeviceId) {
  document.body.classList.add('direct-viewer');
  document.title = 'Reflex · 远程桌面';
  logoutButton.hidden = true;
  document.querySelector('.topbar-right').insertBefore(connectionState, accountName);
}

checkService();
initializeAuthentication();

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitAuthentication();
});

authModeButton.addEventListener('click', () => {
  accountMode = accountMode === 'login' ? 'register' : 'login';
  document.querySelector('#login-title').textContent = accountMode === 'login' ? '登录 Reflex' : '创建 Reflex 账号';
  document.querySelector('#login-password').setAttribute('autocomplete', accountMode === 'login' ? 'current-password' : 'new-password');
  document.querySelector('#login-password').value = '';
  loginError.textContent = '';
  loginButton.querySelector('.button-label').textContent = accountMode === 'login' ? '登录' : '创建账号';
  authModeButton.textContent = accountMode === 'login' ? '创建账号' : '返回登录';
});

logoutButton.addEventListener('click', signOut);
refreshDevicesButton.addEventListener('click', loadDevices);
disconnectButton.addEventListener('click', resetSession);

document.querySelector('#quality-button').addEventListener('click', () => openViewerDialog(qualityDialog));
document.querySelector('#session-tools-button').addEventListener('click', () => openViewerDialog(toolsDialog));
for (const button of document.querySelectorAll('[data-open-guide]')) {
  button.addEventListener('click', () => openViewerDialog(guideDialog));
}
for (const dialog of [qualityDialog, guideDialog, toolsDialog]) {
  dialog.addEventListener('close', startGamepadPolling);
}
qualityForm.addEventListener('submit', (event) => {
  event.preventDefault();
  qualityPreferences = readQualityPreferences();
  const key = selectedDevice ? qualityPreferenceKey + ':' + selectedDevice.id : qualityPreferenceKey;
  try { localStorage.setItem(key, JSON.stringify(qualityPreferences)); } catch {}
  if (qualitySupported) sendQualityPreferences();
  else qualityStatus.textContent = peerConnection ? '偏好已保存，当前主机尚未支持远程画质设置。' : '偏好已保存，将在连接后应用。';
});
for (const button of qualityForm.querySelectorAll('[data-preset]')) {
  button.addEventListener('click', () => {
    const [height, fps, mbps] = button.dataset.preset.split(',');
    qualityForm.elements.height.value = height;
    qualityForm.elements.fps.value = fps;
    qualityForm.elements.mbps.value = mbps;
    qualityForm.requestSubmit(qualityApply);
  });
}
switchSource.addEventListener('click', () => sessionFiles?.send({ type: 'capture:set', sourceId: sourceSelect.value }));
clipboardSend.addEventListener('click', async () => {
  let text = clipboardText.value;
  if (!text && navigator.clipboard?.readText) text = await navigator.clipboard.readText().catch(() => '');
  if (text.length > 16_000) {
    toolsStatus.textContent = '剪贴板文本最多 16,000 个字符。';
    return;
  }
  sessionFiles?.send({ type: 'clipboard:set', text });
});
clipboardGet.addEventListener('click', () => sessionFiles?.send({ type: 'clipboard:get' }));
fileInput.addEventListener('change', () => {
  void sessionFiles?.sendFile(fileInput.files?.[0]);
  fileInput.value = '';
});
fileLink.addEventListener('click', () => {
  const downloadedUrl = fileUrl;
  fileUrl = undefined;
  setTimeout(() => URL.revokeObjectURL(downloadedUrl), 1000);
  fileLink.hidden = true;
});

document.querySelector('#fullscreen-button').addEventListener('click', async () => {
  if (!document.fullscreenElement) await streamStage.requestFullscreen?.();
  else await document.exitFullscreen?.();
});

streamStage.addEventListener('pointerdown', (event) => {
  if (!inputAllowed || qualityDialog.open || toolsDialog.open || event.target.closest('.stage-controls, dialog')) return;
  streamStage.focus({ preventScroll: true });
  const position = pointerPosition(event);
  updateLocalPointer(position);
  activePointerId = event.pointerId;
  try { streamStage.setPointerCapture(event.pointerId); } catch {}
  activeButtons.add(event.button);
  sendInput('actions', {
    type: 'pointer', phase: 'down', ...position, button: event.button, sequence: ++pointerInputSequence
  });
});

window.addEventListener('pointerup', (event) => {
  if (!activeButtons.delete(event.button)) return;
  const position = inputAllowed ? pointerPosition(event) : localPointerPosition;
  if (position) {
    updateLocalPointer(position);
    sendInput('actions', {
      type: 'pointer', phase: 'up', ...position, button: event.button, sequence: ++pointerInputSequence
    });
  }
  if (activeButtons.size === 0) activePointerId = undefined;
});
streamStage.addEventListener('lostpointercapture', () => {
  if (activePointerId !== undefined && !activeButtons.size) activePointerId = undefined;
});
window.addEventListener('pointercancel', () => {
  releaseInputs();
  hideLocalPointer();
});

streamStage.addEventListener('pointermove', (event) => {
  if (event.target.closest('.stage-controls, dialog')) {
    hideLocalPointer();
    return;
  }
  if (!inputAllowed || qualityDialog.open || toolsDialog.open) return;
  const position = pointerPosition(event);
  updateLocalPointer(position);
  sendInput('motion', {
    type: 'pointer-motion', ...position, sequence: ++pointerInputSequence
  });
});

streamStage.addEventListener('pointerleave', (event) => {
  if (event.pointerId !== activePointerId) hideLocalPointer();
});

streamStage.addEventListener('pointerenter', (event) => {
  if (!inputAllowed || inputActions?.readyState !== 'open' || event.target.closest('.stage-controls, dialog')) return;
  updateLocalPointer(pointerPosition(event));
});

streamStage.addEventListener('wheel', (event) => {
  if (!inputAllowed || qualityDialog.open || toolsDialog.open || event.target.closest('.stage-controls, dialog')) return;
  sendInput('motion', { type: 'wheel', deltaY: event.deltaY });
  event.preventDefault();
}, { passive: false });

window.addEventListener('keydown', (event) => {
  if (!isControllingStage()) return;
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(event.code)) event.preventDefault();
  if (!event.repeat) activeKeys.add(event.code);
  sendInput('actions', { type: 'key', phase: 'down', code: event.code, key: event.key, repeat: event.repeat });
});

window.addEventListener('keyup', (event) => {
  if (!activeKeys.has(event.code)) return;
  activeKeys.delete(event.code);
  sendInput('actions', { type: 'key', phase: 'up', code: event.code, key: event.key });
});

window.addEventListener('blur', () => {
  releaseInputs();
  stopGamepadPolling();
  hideLocalPointer();
});
window.addEventListener('focus', startGamepadPolling);
window.addEventListener('gamepadconnected', startGamepadPolling);

function openViewerDialog(dialog) {
  if (document.pointerLockElement) document.exitPointerLock();
  releaseInputs();
  stopGamepadPolling();
  dialog.showModal();
}

function readQualityPreferences() {
  return Object.fromEntries([...new FormData(qualityForm)].map(([name, value]) => [name, Number(value)]));
}

function bindSessionTools(connection) {
  if (typeof window.bindSessionFiles !== 'function') return;
  const channel = connection.createDataChannel('reflex-session-tools');
  toolsChannel = channel;
  const current = () => toolsChannel === channel;
  sessionFiles = window.bindSessionFiles(channel, {
    isEnabled: () => current() && !fileInput.disabled,
    onStatus: (text) => { if (current()) toolsStatus.textContent = text; },
    onFile: (name, blob) => {
      if (!current() || fileUrl) return false;
      fileUrl = URL.createObjectURL(blob);
      fileLink.href = fileUrl;
      fileLink.download = name.replace(/[\\/:]/g, '_');
      fileLink.textContent = '下载 ' + fileLink.download;
      fileLink.hidden = false;
      toolsStatus.textContent = '收到文件，点击下载。';
      return true;
    },
    onMessage: (message) => {
      if (!current()) return;
      if (message?.type === 'tools:ready') {
        clipboardSend.disabled = clipboardGet.disabled = message.clipboard !== true;
        fileInput.disabled = message.files !== true;
        toolsStatus.textContent = message.clipboard || message.files ? '' : '剪贴板和文件需在推流主机上启用。';
      } else if (message?.type === 'capture:list' && Array.isArray(message.sources)) {
        sourceSelect.replaceChildren(...message.sources.map((source) => new Option(source.name, source.id)));
        sourceSelect.value = message.selected;
        sourceSelect.disabled = switchSource.disabled = !sourceSelect.options.length;
        inputAllowed = message.controllable !== false;
        if (!inputAllowed) {
          releaseInputs();
          stopGamepadPolling();
          hideLocalPointer();
          toolsStatus.textContent = '当前采集来源仅观看。';
        } else startGamepadPolling();
      } else if (message?.type === 'tools:status') {
        toolsStatus.textContent = message.text;
      } else if (message?.type === 'clipboard:text' && typeof message.text === 'string') {
        clipboardText.value = message.text;
        toolsStatus.textContent = '已读取，可手动复制到本机剪贴板。';
      }
    }
  });
  channel.addEventListener('close', () => {
    if (!current()) return;
    sourceSelect.disabled = switchSource.disabled = clipboardSend.disabled = clipboardGet.disabled = fileInput.disabled = true;
  });
}

function openQualityChannel(connection) {
  const channel = connection.createDataChannel('reflex-stream-quality');
  qualityChannel = channel;
  qualityStatus.textContent = '正在检测主机画质控制…';
  qualityTimer = setTimeout(() => {
    if (qualityChannel === channel && !qualitySupported) {
      qualityStatus.textContent = '当前主机未响应画质控制。请更新 Windows 或 Linux 客户端。';
    }
  }, 8000);
  channel.addEventListener('message', (event) => {
    if (qualityChannel !== channel) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message?.type === 'ready' && !qualitySupported) {
      clearTimeout(qualityTimer);
      qualitySupported = true;
      sendQualityPreferences();
    } else if (message?.type === 'result' && pendingQualityId !== undefined && message.id === pendingQualityId) {
      finishQualityRequest(message.ok === true ? '上限已应用。' : '主机未能应用设置，请重试。');
    }
  });
  channel.addEventListener('close', () => {
    if (qualityChannel !== channel) return;
    qualitySupported = false;
    finishQualityRequest('画质控制已断开。');
  });
}

function sendQualityPreferences() {
  if (qualityChannel?.readyState !== 'open' || pendingQualityId !== undefined) return;
  const id = ++qualityRequestId;
  try {
    qualityChannel.send(JSON.stringify({ type: 'set', id, ...qualityPreferences }));
  } catch {
    finishQualityRequest('无法发送画质设置，请重试。');
    return;
  }
  pendingQualityId = id;
  qualityApply.disabled = true;
  qualityStatus.textContent = '正在应用画质上限…';
  qualityTimer = setTimeout(() => finishQualityRequest('主机没有确认画质设置，请重试。'), 5000);
}

function finishQualityRequest(status) {
  clearTimeout(qualityTimer);
  pendingQualityId = undefined;
  qualityApply.disabled = false;
  qualityStatus.textContent = status;
}

async function initializeAuthentication() {
  try {
    const configResponse = await fetch('/api/public-config', { cache: 'no-store' });
    if (configResponse.ok) registrationEnabled = (await configResponse.json()).registrationEnabled;
    authModeButton.hidden = !registrationEnabled;
    const response = await fetch('/api/auth/me', { cache: 'no-store' });
    if (!response.ok) return;
    const account = await response.json();
    enterAccount(account.username);
  } catch {
    loginError.textContent = '无法连接 Reflex 服务，请检查服务状态。';
  }
}

async function submitAuthentication() {
  loginError.textContent = '';
  setLoginLoading(true);
  const credentials = {
    username: document.querySelector('#login-username').value,
    password: document.querySelector('#login-password').value
  };
  try {
    const endpoint = accountMode === 'login' ? '/api/auth/login' : '/api/auth/register';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(credentials)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message ?? '登录失败，请重试。');
    enterAccount(result.username);
    if (typeof window.PasswordCredential === 'function' && navigator.credentials?.store) {
      try {
        void navigator.credentials.store(new PasswordCredential({ id: result.username, password: credentials.password })).catch(() => {});
      } catch {}
    }
    document.querySelector('#login-password').value = '';
  } catch (error) {
    loginError.textContent = error.message || '登录失败，请重试。';
  } finally {
    setLoginLoading(false);
  }
}

function enterAccount(username) {
  document.body.classList.add('authenticated');
  accountName.textContent = username;
  logoutButton.textContent = username.slice(0, 1).toUpperCase();
  logoutButton.setAttribute('aria-label', `退出 ${username}`);
  loginError.textContent = '';
  clearInterval(deviceRefreshTimer);
  loadDevices();
  deviceRefreshTimer = setInterval(loadDevices, 12_000);
}

async function signOut() {
  resetSession();
  clearInterval(deviceRefreshTimer);
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  document.body.classList.remove('authenticated');
  accountName.textContent = '';
  deviceList.replaceChildren();
}

async function checkService() {
  try {
    const response = await fetch('/healthz', { cache: 'no-store' });
    if (!response.ok) throw new Error('Service unavailable');
    serverStatusLabel.textContent = '服务在线';
  } catch {
    serverStatusLabel.textContent = '服务连接异常';
    document.querySelector('.status-dot').style.background = '#ff747e';
    document.querySelector('.status-dot').style.boxShadow = '0 0 10px #ff747e82';
  }
}

async function loadDevices() {
  if (!document.body.classList.contains('authenticated')) return;
  refreshDevicesButton.disabled = true;
  try {
    const response = await fetch('/api/devices', { cache: 'no-store' });
    if (response.status === 401) {
      await signOut();
      return;
    }
    if (!response.ok) throw new Error('设备列表暂时无法加载。');
    const { devices } = await response.json();
    renderDevices(desktopDeviceId ? devices.filter((device) => device.id === desktopDeviceId) : devices);
    if (pendingDeviceId) {
      const target = devices.find((device) => device.id === pendingDeviceId);
      pendingDeviceId = undefined;
      if (target?.status === 'online') void joinDevice(target);
      else showError('这台设备已离线，请在主机窗口重新选择设备。');
    }
  } catch (error) {
    deviceList.replaceChildren(createDeviceEmpty('设备列表暂时不可用', error.message));
    if (desktopDeviceId) showError(error.message);
  } finally {
    refreshDevicesButton.disabled = false;
  }
}

function renderDevices(devices) {
  deviceList.replaceChildren();
  const sortedDevices = [...devices].sort((first, second) => {
    if (first.status !== second.status) return first.status === 'online' ? -1 : 1;
    return first.name.localeCompare(second.name);
  });
  if (sortedDevices.length === 0) {
    deviceList.append(createDeviceEmpty('还没有已登记设备', '在 Windows 或 Linux 主机启动 Reflex Host 后，设备会出现在这里。'));
    return;
  }

  for (const device of sortedDevices) {
    const card = document.createElement('div');
    card.className = `device-card${device.status === 'offline' ? ' offline' : ''}`;
    const icon = document.createElement('span');
    icon.className = 'device-card-icon';
    icon.innerHTML = '<svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="12" rx="2"/><path d="M8 20h8M12 16.5V20"/></svg>';
    const copy = document.createElement('span');
    copy.className = 'device-card-copy';
    const name = document.createElement('strong');
    name.textContent = device.name;
    const details = document.createElement('span');
    details.textContent = `${device.platform} · ${device.status === 'online' ? `在线 · ${device.owner}` : `离线 · ${device.owner}`}`;
    copy.append(name, details);
    const button = document.createElement('button');
    button.className = 'device-connect';
    button.type = 'button';
    button.dataset.deviceId = device.id;
    button.dataset.online = String(device.status === 'online');
    button.setAttribute('aria-label', '连接 ' + device.name);
    button.textContent = device.status === 'online' ? '连接' : '离线';
    button.disabled = device.status !== 'online';
    button.addEventListener('click', () => joinDevice(device));
    card.append(icon, copy, button);
    deviceList.append(card);
  }
  setDeviceButtonsLoading(selectedDevice?.id, Boolean(selectedDevice));
}

function createDeviceEmpty(title, message) {
  const empty = document.createElement('div');
  empty.className = 'device-empty';
  const heading = document.createElement('strong');
  heading.textContent = title;
  const description = document.createElement('span');
  description.textContent = message;
  empty.append(heading, description);
  return empty;
}

async function joinDevice(device, retry = false) {
  clearTimeout(reconnectTimer);
  if (!retry) {
    reconnectAttempts = 0;
    rejoinAllowed = false;
    streamFailure = '';
    qualityPreferences = loadQuality(device.id);
  }
  leaveSession(false);
  selectedDevice = device;
  disconnectButton.hidden = false;
  deviceError.textContent = '';
  setDeviceButtonsLoading(device.id, true);
  setConnectionState('正在请求连接', false);
  stageTitle.textContent = '正在连接主机';
  stageMessage.textContent = `正在联系 ${device.name}。`;
  if (desktopDeviceId) document.title = `${device.name} · Reflex`;
  pathLabel.textContent = '正在连接';

  try {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const signalingSocket = new WebSocket(`${protocol}//${location.host}/ws`);
    socket = signalingSocket;
    connectionTimer = setTimeout(() => retryConnection('连接协商超时。'), 30_000);
    signalingSocket.addEventListener('open', () => signalingSocket.send(JSON.stringify({ type: 'device:join', deviceId: device.id })));
    signalingSocket.addEventListener('message', async (event) => {
      if (socket !== signalingSocket) return;
      let message;
      try { message = JSON.parse(event.data); } catch { showError('收到无法识别的信令消息。'); return; }
      if (message.type === 'viewer:pending') {
        setConnectionState('等待主机确认', false);
        stageTitle.textContent = '等待主机确认';
        stageMessage.textContent = `请在 ${message.device.name} 上接受连接请求。`;
        pathLabel.textContent = '待主机确认';
      } else if (message.type === 'viewer:accepted') {
        if (peerConnection) return;
        rejoinAllowed = true;
        hostId = message.hostId;
        try { await beginReceive(message); }
        catch {
          if (socket === signalingSocket) showError('无法初始化媒体连接，请重试。');
        }
      } else if (message.type === 'signal') {
        if (message.from === hostId) await handleSignal(message.payload);
      } else if (message.type === 'session:error') {
        if (retry && ['host_offline', 'host_busy'].includes(message.code)) {
          retryConnection('主机暂未恢复可用。');
          return;
        }
        const labels = {
          host_offline: '这台设备已离线。',
          host_busy: '主机正在处理另一个连接。',
          viewer_rejected: '主机拒绝了连接请求。',
          join_rate_limited: '连接请求过于频繁，请稍后重试。'
        };
        showError(labels[message.code] ?? '无法连接这台设备，请重试。');
      } else if (message.type === 'session:ended') {
        if (message.reason === 'host_disconnected') retryConnection('主机连接中断。');
        else {
          resetSession();
          stageMessage.textContent = '主机已结束串流。';
        }
      }
    });
    signalingSocket.addEventListener('error', () => {
      if (socket === signalingSocket) retryConnection('VPS 信令连接失败。');
    });
    signalingSocket.addEventListener('close', () => {
      if (socket === signalingSocket) retryConnection('VPS 信令连接关闭。');
    });
  } catch (error) {
    showError(error.message || '连接失败，请重试。');
  }
}

async function beginReceive(message) {
  setConnectionState('建立媒体连接', false);
  stageTitle.textContent = '正在建立媒体连接';
  stageMessage.textContent = `正在连接 ${message.device?.name ?? selectedDevice?.name ?? '主机'}。`;
  connectedDevice.textContent = message.device.name;

  const connection = new RTCPeerConnection({ iceServers: message.iceServers });
  peerConnection = connection;
  peerConnection.addTransceiver('video', { direction: 'recvonly' });
  peerConnection.addTransceiver('audio', { direction: 'recvonly' });
  inputMotion = peerConnection.createDataChannel('reflex-input-motion', { ordered: false, maxRetransmits: 0 });
  inputActions = peerConnection.createDataChannel('reflex-input-actions', { ordered: true });
  inputActions.addEventListener('open', startGamepadPolling);
  openQualityChannel(connection);
  bindSessionTools(connection);

  const receivedStream = new MediaStream();
  video.srcObject = receivedStream;
  peerConnection.addEventListener('track', (event) => {
    if (peerConnection !== connection) return;
    if (!receivedStream.getTracks().some((track) => track.id === event.track.id)) receivedStream.addTrack(event.track);
    for (const track of event.streams[0]?.getTracks() ?? []) {
      if (!receivedStream.getTracks().some((existingTrack) => existingTrack.id === track.id)) receivedStream.addTrack(track);
    }
    video.play().catch(() => {});
    video.addEventListener('playing', () => {
      streamStage.classList.add('has-video');
      connectedDevice.textContent = selectedDevice?.name ?? 'Reflex Host';
    }, { once: true });
  });

  peerConnection.addEventListener('connectionstatechange', () => {
    if (peerConnection !== connection) return;
    const state = connection.connectionState;
    if (state === 'connected') {
      clearTimeout(connectionTimer);
      clearTimeout(disconnectTimer);
      reconnectAttempts = 0;
      streamFailure = '';
      setDeviceButtonsLoading(selectedDevice?.id, true);
      setConnectionState('已连接', true);
      pathLabel.textContent = 'WebRTC';
      streamStage.classList.add('connected');
      stageTitle.textContent = '媒体链路已建立';
      stageMessage.textContent = '等待主机发送画面。';
      startStats(connection);
    } else if (state === 'failed' || state === 'closed') {
      retryConnection('ICE 媒体连接失败，未建立直连或中继。');
    } else if (state === 'disconnected') {
      clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => {
        if (peerConnection === connection && connection.connectionState === 'disconnected') retryConnection('媒体连接中断。');
      }, 3000);
    } else {
      setConnectionState('建立媒体连接', false);
    }
  });

  peerConnection.addEventListener('iceconnectionstatechange', () => {
    if (peerConnection === connection && connection.iceConnectionState === 'failed') retryConnection('ICE 失败，请检查网络和 TURN 中继。');
  });
  connection.addEventListener('icecandidateerror', ({ errorCode, url }) => {
    if (peerConnection === connection && typeof url === 'string' && /^turns?:/i.test(url)) {
      streamFailure = 'TURN 候选收集错误 ' + errorCode;
      diagnostics.textContent = streamFailure;
    }
  });
  const localCandidates = [];
  let offerSent = false;
  peerConnection.addEventListener('icecandidate', (event) => {
    if (peerConnection !== connection || !event.candidate) return;
    if (offerSent) sendSignal({ kind: 'candidate', candidate: event.candidate });
    else localCandidates.push(event.candidate);
  });

  const offer = await connection.createOffer();
  await connection.setLocalDescription(offer);
  if (peerConnection !== connection) return;
  sendSignal({ kind: 'offer', sdp: connection.localDescription });
  offerSent = true;
  for (const candidate of localCandidates) sendSignal({ kind: 'candidate', candidate });
}

async function handleSignal(payload) {
  const connection = peerConnection;
  if (!connection || !payload) return;
  try {
    if (payload.kind === 'answer') {
      await connection.setRemoteDescription(payload.sdp);
      if (peerConnection !== connection) return;
      const candidates = pendingCandidates;
      pendingCandidates = [];
      for (const candidate of candidates) await connection.addIceCandidate(candidate);
      return;
    }
    if (payload.kind === 'candidate' && payload.candidate) {
      if (connection.remoteDescription) await connection.addIceCandidate(payload.candidate);
      else pendingCandidates.push(payload.candidate);
    }
  } catch {
    if (peerConnection === connection) showError('协商媒体连接时发生错误，请重新连接。');
  }
}

function sendSignal(payload) {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'signal', target: hostId, payload }));
  }
}

function sendInput(channel, payload) {
  const dataChannel = channel === 'motion' ? inputMotion : inputActions;
  if (dataChannel?.readyState !== 'open') return;
  if (channel === 'motion' && dataChannel.bufferedAmount > 16 * 1024) return;
  dataChannel.send(JSON.stringify(payload));
}

function pointerPosition(event) {
  return pointerPositionFromPoint(event.clientX, event.clientY);
}

function pointerPositionFromPoint(clientX, clientY) {
  const content = videoContentBounds();
  if (!content.width || !content.height) return { x: 0.5, y: 0.5 };
  return {
    x: Math.max(0, Math.min(1, (clientX - content.left) / content.width)),
    y: Math.max(0, Math.min(1, (clientY - content.top) / content.height))
  };
}

function videoContentBounds() {
  const bounds = video.getBoundingClientRect();
  const videoRatio = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : bounds.width / bounds.height;
  const containerRatio = bounds.width / bounds.height;
  const width = containerRatio > videoRatio ? bounds.height * videoRatio : bounds.width;
  const height = containerRatio > videoRatio ? bounds.height : bounds.width / videoRatio;
  const left = bounds.left + (bounds.width - width) / 2;
  const top = bounds.top + (bounds.height - height) / 2;
  return { left, top, width, height };
}

function updateLocalPointer(position) {
  if (!inputAllowed || inputActions?.readyState !== 'open' || !position) return hideLocalPointer();
  localPointerPosition = position;
  const content = videoContentBounds();
  const stageBounds = streamStage.getBoundingClientRect();
  localPointer.style.left = `${content.left - stageBounds.left + position.x * content.width - 2}px`;
  localPointer.style.top = `${content.top - stageBounds.top + position.y * content.height - 2}px`;
  localPointer.hidden = false;
  streamStage.classList.add('local-pointer-visible');
}

function hideLocalPointer() {
  localPointer.hidden = true;
  streamStage.classList.remove('local-pointer-visible');
}

function isControllingStage() {
  return inputAllowed && (document.pointerLockElement === streamStage || document.activeElement === streamStage);
}

function releaseInputs() {
  for (const code of activeKeys) sendInput('actions', { type: 'key', phase: 'up', code });
  activeKeys.clear();
  for (const button of activeButtons) {
    sendInput('actions', {
      type: 'pointer', phase: 'up', ...localPointerPosition, button, sequence: ++pointerInputSequence
    });
  }
  activeButtons.clear();
  activePointerId = undefined;
}

function startGamepadPolling() {
  if (inputAllowed && !gamepadFrame && !qualityDialog.open && !guideDialog.open && !toolsDialog.open && document.hasFocus() && inputActions?.readyState === 'open') {
    gamepadFrame = requestAnimationFrame(pollGamepads);
  }
}

function stopGamepadPolling() {
  cancelAnimationFrame(gamepadFrame);
  gamepadFrame = 0;
  if (gamepadSnapshot) sendInput('actions', { type: 'gamepad-state', axes: [0, 0], buttons: [] });
  gamepadSnapshot = '';
}

function pollGamepads() {
  gamepadFrame = 0;
  let gamepad;
  try {
    gamepad = [...(navigator.getGamepads?.() ?? [])].find((pad) => pad?.mapping === 'standard');
  } catch {
    stopGamepadPolling();
    return;
  }
  if (gamepad) {
    const axes = Array.from({ length: 4 }, (_, index) => {
      const value = gamepad.axes[index] || 0;
      return Math.abs(value) >= 0.08 ? Math.round(value * 1000) / 1000 : 0;
    });
    const buttons = gamepad.buttons.slice(0, 17).map((button, index) =>
      index === 6 || index === 7 ? Math.round(button.value * 255) / 255 : Number(button.pressed));
    const snapshot = JSON.stringify([axes, buttons]);
    if (snapshot !== gamepadSnapshot) {
      sendInput('actions', { type: 'gamepad-state', axes, buttons });
      gamepadSnapshot = snapshot;
    }
  } else {
    if (gamepadSnapshot && inputActions?.readyState === 'open') {
      sendInput('actions', { type: 'gamepad-state', axes: [0, 0, 0, 0], buttons: [] });
      gamepadSnapshot = '';
    }
    return;
  }
  startGamepadPolling();
}

function startStats(connection) {
  clearInterval(statsTimer);
  let previousVideo;
  let sampling = false;
  statsTimer = setInterval(async () => {
    if (sampling || peerConnection !== connection) return;
    sampling = true;
    const stats = await connection.getStats().catch(() => null);
    sampling = false;
    if (!stats || peerConnection !== connection || connection.connectionState !== 'connected') return;

    const reports = [...stats.values()];
    const inbound = reports.find((report) => report.type === 'inbound-rtp' && report.kind === 'video');
    if (inbound?.frameWidth && inbound.frameHeight) resolutionMetric.textContent = `${inbound.frameWidth}×${inbound.frameHeight}`;
    if (inbound?.framesPerSecond != null) fpsMetric.textContent = `${Math.round(inbound.framesPerSecond)} FPS`;

    const previous = inbound && previousVideo?.id === inbound.id ? previousVideo : undefined;
    if (inbound && previous && inbound.bytesReceived >= previous.bytesReceived) {
      const elapsedMs = inbound.timestamp - previous.timestamp;
      const receivedBytes = inbound.bytesReceived - previous.bytesReceived;
      if (elapsedMs > 0) bitrateMetric.textContent = `${(receivedBytes * 8 / elapsedMs / 1000).toFixed(1)} Mbps`;
    } else {
      bitrateMetric.textContent = '— Mbps';
    }
    previousVideo = inbound;

    const transport = stats.get(inbound?.transportId) ?? reports.find((report) => report.type === 'transport' && report.selectedCandidatePairId);
    const pair = stats.get(transport?.selectedCandidatePairId);
    const local = stats.get(pair?.localCandidateId);
    const remote = stats.get(pair?.remoteCandidateId);
    let route = '—';
    if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') route = 'TURN 中继';
    else if (local?.candidateType && remote?.candidateType) route = '直连';
    routeMetric.textContent = route;
    pathLabel.textContent = route === '—' ? 'WebRTC' : route;
    latencyMetric.textContent = pair?.currentRoundTripTime == null ? '— ms RTT' : `${Math.round(pair.currentRoundTripTime * 1000)} ms RTT`;
    const received = inbound?.packetsReceived - previous?.packetsReceived;
    const lost = Math.max(0, inbound?.packetsLost - previous?.packetsLost);
    const decoded = inbound?.framesDecoded - previous?.framesDecoded;
    const decodeTime = inbound?.totalDecodeTime - previous?.totalDecodeTime;
    const format = (value, suffix) => Number.isFinite(value) ? value.toFixed(1) + suffix : '—';
    diagnostics.textContent = [
      `媒体路径 ${route} · ${local?.protocol?.toUpperCase() ?? '—'} · ${latencyMetric.textContent}`,
      `丢包 ${format(lost * 100 / (received + lost), '%')} · 抖动 ${format(inbound?.jitter * 1000, ' ms')} · 解码 ${format(decodeTime * 1000 / decoded, ' ms/帧')}`,
      streamFailure
    ].filter(Boolean).join('\n');
  }, 1200);
}

function showError(message) {
  resetSession();
  deviceError.textContent = message;
  setConnectionState('连接失败', false);
  stageTitle.textContent = '暂时无法连接';
  stageMessage.textContent = message;
  pathLabel.textContent = '连接失败';
  diagnostics.textContent = message;
}

function retryConnection(message) {
  const device = selectedDevice;
  if (!rejoinAllowed || !device || reconnectAttempts >= 4) {
    showError(streamFailure ? message + ' ' + streamFailure : message);
    return;
  }
  leaveSession();
  const delay = [1000, 2000, 4000, 8000][reconnectAttempts++];
  setConnectionState('正在重连', false);
  stageTitle.textContent = '正在重连';
  stageMessage.textContent = message + ' 将重新连接 ' + device.name + '。';
  diagnostics.textContent = stageMessage.textContent;
  reconnectTimer = setTimeout(() => void joinDevice(device, true), delay);
}

function resetSession() {
  clearTimeout(reconnectTimer);
  reconnectAttempts = 0;
  rejoinAllowed = false;
  leaveSession();
  selectedDevice = undefined;
  disconnectButton.hidden = true;
  deviceError.textContent = '';
  setDeviceButtonsLoading(undefined, false);
  setConnectionState('待连接', false);
  stageTitle.textContent = '画面准备就绪';
  stageMessage.textContent = '从设备列表中选择一台在线主机。';
  connectedDevice.textContent = '尚未连接主机';
  pathLabel.textContent = '等待主机';
}

function setConnectionState(label, connected) {
  connectionState.textContent = label;
  connectionState.classList.toggle('connected', connected);
}

function setLoginLoading(loading) {
  loginButton.disabled = loading;
  loginButton.classList.toggle('loading', loading);
  loginButton.querySelector('.button-label').textContent = loading ? '请稍候…' : accountMode === 'login' ? '登录' : '创建账号';
}

function setDeviceButtonsLoading(deviceId, loading) {
  const buttons = deviceList.querySelectorAll('.device-connect');
  for (const button of buttons) {
    const online = button.dataset.online === 'true';
    button.disabled = loading || !online;
    const selected = online && loading && button.dataset.deviceId === deviceId;
    button.textContent = !online ? '离线' : selected ? '当前设备' : '连接';
  }
}

function leaveSession(notify = true) {
  clearTimeout(connectionTimer);
  clearTimeout(disconnectTimer);
  if (notify && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'session:leave' }));
  socket?.close();
  socket = undefined;
  hostId = undefined;
  closePeerConnection();
}

function closePeerConnection() {
  clearInterval(statsTimer);
  releaseInputs();
  if (document.pointerLockElement) document.exitPointerLock();
  stopGamepadPolling();
  const connection = peerConnection;
  peerConnection = undefined;
  qualityChannel = undefined;
  qualitySupported = false;
  finishQualityRequest('可在连接前保存偏好。');
  connection?.close();
  toolsChannel = undefined;
  sessionFiles = undefined;
  inputAllowed = true;
  activePointerId = undefined;
  localPointerPosition = undefined;
  hideLocalPointer();
  sourceSelect.replaceChildren();
  sourceSelect.disabled = switchSource.disabled = clipboardSend.disabled = clipboardGet.disabled = fileInput.disabled = true;
  clipboardText.value = '';
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  fileUrl = undefined;
  fileLink.hidden = true;
  fileLink.removeAttribute('href');
  toolsStatus.textContent = '连接支持串流工具的主机后可用。';
  diagnostics.textContent = '连接后显示网络与解码数据。';
  inputMotion = undefined;
  inputActions = undefined;
  hostId = undefined;
  pendingCandidates = [];
  video.srcObject = null;
  streamStage.classList.remove('has-video', 'connected');
  resolutionMetric.textContent = '—';
  fpsMetric.textContent = '— FPS';
  bitrateMetric.textContent = '— Mbps';
  latencyMetric.textContent = '— ms RTT';
  routeMetric.textContent = '—';
}
