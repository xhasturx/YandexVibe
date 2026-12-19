const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopAPI', {
  windowControl: (action) => ipcRenderer.send('ym:window:control', action),
  onWindowState: (callback) => ipcRenderer.on('ym:window:state', (event, state) => callback(state)),
  request: (token, path, method, body) => ipcRenderer.invoke('ym:request', { token: token, path: path, method: method, body: body }),
  getStreamUrl: (token, trackId) => ipcRenderer.invoke('ym:stream', { token: token, trackId: trackId }),
  loginWithYandexId: () => ipcRenderer.invoke('ym:login'),
  getLyrics: (token, track) => ipcRenderer.invoke('ym:lyrics', { token: token, trackId: track.id, title: track.title, artist: track.artist, duration: track.duration }),
  transcribeLyrics: (token, track) => ipcRenderer.invoke('ym:whisper:transcribe', { token: token, trackId: track.id, title: track.title, artist: track.artist, duration: track.duration }),
  getTrackLyricsText: (token, track) => ipcRenderer.invoke('ym:lyrics:text', { token: token, trackId: track.id }),
  onLyricsAligned: (callback) => ipcRenderer.on('ym:lyrics:aligned', (event, payload) => callback(payload)),
  getUpdateState: () => ipcRenderer.invoke('ym:update:state'),
  checkForUpdates: () => ipcRenderer.invoke('ym:update:check'),
  installUpdate: () => ipcRenderer.invoke('ym:update:install'),
  openUpdateRelease: () => ipcRenderer.invoke('ym:update:open-release'),
  onUpdateProgress: (callback) => ipcRenderer.on('ym:update:progress', (event, payload) => callback(payload)),
  loadAuth: () => ipcRenderer.invoke('ym:auth:get'),
  saveAuth: (payload) => ipcRenderer.invoke('ym:auth:set', payload),
  clearAuth: () => ipcRenderer.invoke('ym:auth:clear'),
  updateDiscordPresence: (payload) => ipcRenderer.invoke('ym:discord:update', payload),
  clearDiscordPresence: () => ipcRenderer.invoke('ym:discord:clear'),
  onDiscordStatus: (callback) => ipcRenderer.on('ym:discord:status', (event, payload) => callback(payload))
});
