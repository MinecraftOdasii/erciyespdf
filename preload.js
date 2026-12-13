const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('native', {
  getInitialFile: () => ipcRenderer.invoke('get-initial-file'),
  openDialog: () => ipcRenderer.invoke('open-dialog'),
  saveDialog: (name, bytes) => ipcRenderer.invoke('save-dialog', name, bytes),
  onOpenFile: (cb) => ipcRenderer.on('open-file', (_e, f) => cb(f)),
});
