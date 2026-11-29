'use strict';
// Exposes a small, fixed set of desktop abilities to the UI as window.desktop (no Node access in the page itself).
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('desktop', {
  info: ipcRenderer.sendSync('desktop:info'),
  fs: {
    read: (uri, o) => call('fs:read', uri, o),
    write: (uri, data, o) => call('fs:write', uri, data, o),
    move: (from, to) => call('fs:move', from, to),
    copy: (from, to) => call('fs:copy', from, to),
    delete: (uri, o) => call('fs:delete', uri, o),
    mkdir: (uri, o) => call('fs:mkdir', uri, o),
    readdir: (uri) => call('fs:readdir', uri),
    info: (uri) => call('fs:info', uri),
    child: (dirUri, name, isDir) => call('fs:child', dirUri, name, isDir),
  },
  dialog: {
    pickFiles: (o) => call('dialog:pickFiles', o),
    pickFolder: () => call('dialog:pickFolder'),
    createFile: (dirUri, name, mime) => call('dialog:createFile', dirUri, name, mime),
    message: (o) => call('dialog:message', o),
  },
  net: {
    fetch: (id, url, o) => call('net:fetch', id, url, o),
    abort: (id) => ipcRenderer.send('net:abort', id),
  },
  openExternal: (url) => call('shell:open', url),
  update: {
    install: (o) => call('update:install', o),
    onProgress: (cb) => {
      const h = (_e, p) => cb(p);
      ipcRenderer.on('update:progress', h);
      return () => ipcRenderer.removeListener('update:progress', h);
    },
  },
  window: {
    onClosing: (cb) => { ipcRenderer.on('window:closing', () => cb()); },
    closingDone: () => ipcRenderer.send('window:closing-done'),
  },
});
