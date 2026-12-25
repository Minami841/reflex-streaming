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

let socket;
let peerConnection;
let inputMotion;
let inputActions;
let activeKeys = new Set();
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

try {
  const preferences = JSON.parse(localStorage.getItem(qualityPreferenceKey));
  for (const select of qualityForm.querySelectorAll('select')) {
    const value = String(preferences?.[select.name]);
    if ([...select.options].some((option) => option.value === value)) select.value = value;
  }
} catch {}
let qualityPreferences = readQualityPreferences();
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
for (const button of document.querySelectorAll('[data-open-guide]')) {
  button.addEventListener('click', () => openViewerDialog(guideDialog));
}
for (const dialog of [qualityDialog, guideDialog]) {
  dialog.addEventListener('close', startGamepadPolling);
}
qualityForm.addEventListener('submit', (event) => {
  event.preventDefault();
  qualityPreferences = readQualityPreferences();
  try { localStorage.setItem(qualityPreferenceKey, JSON.stringify(qualityPreferences)); } catch {}
  if (qualitySupported) sendQualityPreferences();
  else qualityStatus.textContent = peerConnection ? '偏好已保存，当前主机尚未支持远程画质设置。' : '偏好已保存，将在连接后应用。';
});

document.querySelector('#fullscreen-button').addEventListener('click', async () => {
  if (!document.fullscreenElement) await streamStage.requestFullscreen?.();
  else await document.exitFullscreen?.();
});

streamStage.addEventListener('pointerdown', (event) => {
  if (qualityDialog.open || event.target.closest('.stage-controls, dialog')) return;
  streamStage.focus({ preventScroll: true });
  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && event.pointerType === 'mouse') {
    streamStage.requestPointerLock?.();
  }
  sendInput('actions', { type: 'pointer', phase: 'down', ...pointerPosition(event), button: event.button });
});

streamStage.addEventListener('pointerup', (event) => {
  if (qualityDialog.open || event.target.closest('.stage-controls, dialog')) return;
  sendInput('actions', { type: 'pointer', phase: 'up', ...pointerPosition(event), button: event.button });
});

streamStage.addEventListener('pointermove', (event) => {
  if (qualityDialog.open || event.target.closest('.stage-controls, dialog')) return;
  if (document.pointerLockElement === streamStage) {
    sendInput('motion', { type: 'pointer-motion', dx: event.movementX, dy: event.movementY });
    return;
  }
  if (event.buttons !== 0) sendInput('motion', { type: 'pointer-motion', ...pointerPosition(event) });
});

streamStage.addEventListener('wheel', (event) => {
  if (qualityDialog.open || event.target.closest('.stage-controls, dialog')) return;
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
  releaseKeys();
  stopGamepadPolling();
});
window.addEventListener('focus', startGamepadPolling);
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement !== streamStage) releaseKeys();
});
window.addEventListener('gamepadconnected', startGamepadPolling);

function openViewerDialog(dialog) {
  if (document.pointerLockElement) document.exitPointerLock();
  releaseKeys();
  stopGamepadPolling();
  dialog.showModal();
}

function readQualityPreferences() {
  return Object.fromEntries([...new FormData(qualityForm)].map(([name, value]) => [name, Number(value)]));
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

async function joinDevice(device) {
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
    connectionTimer = setTimeout(() => showError('连接超时，请检查主机后重试。'), 60_000);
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
        hostId = message.hostId;
        try { await beginReceive(message); }
        catch {
          if (socket === signalingSocket) showError('无法初始化媒体连接，请重试。');
        }
      } else if (message.type === 'signal') {
        if (message.from === hostId) await handleSignal(message.payload);
      } else if (message.type === 'session:error') {
        const labels = {
          host_offline: '这台设备已离线。',
          host_busy: '主机正在处理另一个连接。',
          viewer_rejected: '主机拒绝了连接请求。',
          join_rate_limited: '连接请求过于频繁，请稍后重试。'
        };
        showError(labels[message.code] ?? '无法连接这台设备，请重试。');
      } else if (message.type === 'session:ended') {
        showError('主机已断开连接。');
      }
    });
    signalingSocket.addEventListener('error', () => {
      if (socket === signalingSocket) showError('信令服务连接失败，请检查网络后重试。');
    });
    signalingSocket.addEventListener('close', () => {
      if (socket === signalingSocket) showError('信令连接已关闭。');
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
      setDeviceButtonsLoading(selectedDevice?.id, true);
      setConnectionState('已连接', true);
      pathLabel.textContent = 'WebRTC';
      streamStage.classList.add('connected');
      stageTitle.textContent = '媒体链路已建立';
      stageMessage.textContent = '等待主机发送画面。';
      startStats(connection);
    } else if (state === 'failed' || state === 'closed') {
      showError('媒体连接失败，请检查主机网络或 TURN 配置。');
    } else {
      setConnectionState('建立媒体连接', false);
    }
  });

  peerConnection.addEventListener('iceconnectionstatechange', () => {
    if (peerConnection === connection && connection.iceConnectionState === 'failed') showError('ICE 连接失败，请确认 VPS 的 TURN 中继端口已开放。');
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
  const bounds = video.getBoundingClientRect();
  const videoRatio = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : bounds.width / bounds.height;
  const containerRatio = bounds.width / bounds.height;
  const width = containerRatio > videoRatio ? bounds.height * videoRatio : bounds.width;
  const height = containerRatio > videoRatio ? bounds.height : bounds.width / videoRatio;
  const left = bounds.left + (bounds.width - width) / 2;
  const top = bounds.top + (bounds.height - height) / 2;
  return {
    x: Math.max(0, Math.min(1, (event.clientX - left) / width)),
    y: Math.max(0, Math.min(1, (event.clientY - top) / height))
  };
}

function isControllingStage() {
  return document.pointerLockElement === streamStage || document.activeElement === streamStage;
}

function releaseKeys() {
  for (const code of activeKeys) sendInput('actions', { type: 'key', phase: 'up', code });
  activeKeys.clear();
}

function startGamepadPolling() {
  if (!gamepadFrame && !qualityDialog.open && !guideDialog.open && document.hasFocus() && inputActions?.readyState === 'open') {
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
    const axes = Array.from({ length: 2 }, (_, index) => {
      const value = gamepad.axes[index] || 0;
      return value > 0.25 ? 1 : value < -0.25 ? -1 : 0;
    });
    const buttons = gamepad.buttons.slice(0, 16).map((button) => button.pressed ? 1 : 0);
    const snapshot = JSON.stringify([axes, buttons]);
    if (snapshot !== gamepadSnapshot) {
      sendInput('actions', { type: 'gamepad-state', axes, buttons });
      gamepadSnapshot = snapshot;
    }
  } else {
    if (gamepadSnapshot) stopGamepadPolling();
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

    if (inbound && previousVideo && inbound.id === previousVideo.id && inbound.bytesReceived >= previousVideo.bytesReceived) {
      const elapsedMs = inbound.timestamp - previousVideo.timestamp;
      const receivedBytes = inbound.bytesReceived - previousVideo.bytesReceived;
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
  }, 1200);
}

function showError(message) {
  resetSession();
  deviceError.textContent = message;
  setConnectionState('连接失败', false);
  stageTitle.textContent = '暂时无法连接';
  stageMessage.textContent = message;
  pathLabel.textContent = '连接失败';
}

function resetSession() {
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
  if (notify && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'session:leave' }));
  socket?.close();
  socket = undefined;
  hostId = undefined;
  closePeerConnection();
}

function closePeerConnection() {
  clearInterval(statsTimer);
  releaseKeys();
  stopGamepadPolling();
  const connection = peerConnection;
  peerConnection = undefined;
  qualityChannel = undefined;
  qualitySupported = false;
  finishQualityRequest('可在连接前保存偏好。');
  connection?.close();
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
