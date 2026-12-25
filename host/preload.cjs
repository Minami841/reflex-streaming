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
  getDisplaySource: () => ipcRenderer.invoke('host:get-display-source'),
  login: (credentials) => ipcRenderer.invoke('host:login', credentials),
  logout: () => ipcRenderer.invoke('host:logout'),
  respondToViewer: (viewerId, accept) => ipcRenderer.send('host:viewer-response', { viewerId, accept }),
  sendSignal: (viewerId, signal) => ipcRenderer.send('host:signal', { viewerId, payload: signal }),
  endViewer: (viewerId) => ipcRenderer.send('host:viewer-end', { viewerId }),
  injectInput: (input) => ipcRenderer.send('host:input', input),
  debugLog: (message) => ipcRenderer.send('host:debug-log', String(message).slice(0, 1000)),
  onEvent: (listener) => {
    const handler = (_event, message) => listener(message);
    ipcRenderer.on('host:event', handler);
    return () => ipcRenderer.removeListener('host:event', handler);
  }
});
