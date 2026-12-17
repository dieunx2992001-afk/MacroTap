'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('rv', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  setOpenAtLogin: (on) => ipcRenderer.invoke('login-item:set', on),
  getScreenSource: () => ipcRenderer.invoke('screen:source'),
  confirm: (info) => ipcRenderer.invoke('session:confirm', info),
  setSessionActive: (active) => ipcRenderer.send('session:active', active),
  input: (msg) => ipcRenderer.send('input', msg),
  openViewer: (opts) => ipcRenderer.invoke('viewer:open', opts),
});
