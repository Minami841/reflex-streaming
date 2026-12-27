const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('reflexHost', {
  getSettings: () => ipcRenderer.invoke('host:get-settings'),
  getServerStatus: () => ipcRenderer.invoke('host:get-server-status'),
  startLocalServer: (configuration) => ipcRenderer.invoke('host:start-local-server', configuration),
  stopLocalServer: () => ipcRenderer.invoke('host:stop-local-server'),
  deployVps: (configuration) => ipcRenderer.invoke('host:deploy-vps', configuration),
  chooseServerFile: (kind) => ipcRenderer.invoke('host:choose-server-file', kind),
  getDevices: () => ipcRenderer.invoke('host:get-devices'),
  openViewer: (deviceId) => ipcRenderer.invoke('host:open-viewer', deviceId),
  getDisplaySource: (sourceId) => ipcRenderer.invoke('host:get-display-source', sourceId),
  listDisplaySources: () => ipcRenderer.invoke('host:list-display-sources'),
  setCaptureDisplay: (sourceId, viewerId, persist) => ipcRenderer.invoke('host:set-capture-display', sourceId, viewerId, persist),
  setSessionTools: (options) => ipcRenderer.invoke('host:set-session-tools', options),
  readClipboard: (viewerId) => ipcRenderer.invoke('host:clipboard-read', viewerId),
  writeClipboard: (viewerId, text) => ipcRenderer.invoke('host:clipboard-write', viewerId, text),
  chooseSessionFile: (viewerId) => ipcRenderer.invoke('host:choose-session-file', viewerId),
  saveReceivedFile: (viewerId, name, bytes) => ipcRenderer.invoke('host:save-received-file', viewerId, name, bytes),
  discoverServers: () => ipcRenderer.invoke('host:discover-servers'),
  configureWake: (deviceId, options) => ipcRenderer.invoke('host:configure-wake', deviceId, options),
  wakeDevice: (deviceId) => ipcRenderer.invoke('host:wake-device', deviceId),
  login: (credentials) => ipcRenderer.invoke('host:login', credentials),
  showWindow: () => ipcRenderer.invoke('host:show-window'),
  logout: () => ipcRenderer.invoke('host:logout'),
  respondToViewer: (viewerId, accept) => ipcRenderer.send('host:viewer-response', { viewerId, accept }),
  sendSignal: (viewerId, signal) => ipcRenderer.send('host:signal', { viewerId, payload: signal }),
  endViewer: (viewerId, interrupted) => ipcRenderer.send('host:viewer-end', { viewerId, interrupted }),
  injectInput: (input) => ipcRenderer.send('host:input', input),
  debugLog: (message) => ipcRenderer.send('host:debug-log', String(message).slice(0, 1000)),
  onEvent: (listener) => {
    const handler = (_event, message) => listener(message);
    ipcRenderer.on('host:event', handler);
    return () => ipcRenderer.removeListener('host:event', handler);
  }
});
