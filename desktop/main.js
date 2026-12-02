'use strict';
// Electron main process: the desktop (Linux) shell around the same React Native UI that runs on Android.
// It serves the exported web bundle, gives the UI access to the file system, native dialogs and the network,
// and wires up media keys. The UI talks to this file through preload.js (window.desktop).

const { app, BrowserWindow, protocol, ipcMain, dialog, shell, net, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { pathToFileURL, fileURLToPath } = require('url');

const SCHEME = 'mp3nano';
// mp3nano://app/...    the exported UI (dist-web)
// mp3nano://docs/...   the app's own storage (library, copied songs, covers, backups)
// mp3nano://cache/...  temporary files
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

// Wayland where available, X11 otherwise; and let Chromium publish the player to MPRIS / media keys.
app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
app.commandLine.appendSwitch('enable-features', 'MediaSessionService,HardwareMediaKeyHandling');

// Same code runs from the repo (desktop/ next to dist-web/) and from the packaged app (everything in one folder).
const firstExisting = (...c) => c.find((p) => fs.existsSync(p)) || c[0];
const WEB_ROOT = firstExisting(path.join(__dirname, 'dist-web'), path.join(__dirname, '..', 'dist-web'));
const ICON = firstExisting(path.join(__dirname, 'icon.png'), path.join(__dirname, '..', 'assets', 'icon.png'));
const DATA_ROOT = path.join(app.getPath('userData'), 'files');
const CACHE_ROOT = path.join(app.getPath('userData'), 'cache');
const ARCH_LABEL = { arm64: 'aarch64', x64: 'x86_64', arm: 'armv7l', ia32: 'i386' }[process.arch] || process.arch;

let win = null;

/* ---------- uri <-> path ---------- */
const inside = (root, p) => p === root || p.startsWith(root + path.sep);

function resolveUri(uri) {
  uri = String(uri || '');
  if (uri.startsWith(SCHEME + '://')) {
    const u = new URL(uri);
    const root = u.hostname === 'docs' ? DATA_ROOT : u.hostname === 'cache' ? CACHE_ROOT : null;
    if (!root) throw new Error('Unknown location');
    const full = path.resolve(root, '.' + decodeURIComponent(u.pathname));
    if (!inside(root, full)) throw new Error('Outside app storage');
    return full;
  }
  if (uri.startsWith('file://')) return fileURLToPath(uri);
  if (path.isAbsolute(uri)) return uri;
  throw new Error('Unsupported location: ' + uri);
}
const inAppStorage = (p) => inside(DATA_ROOT, p) || inside(CACHE_ROOT, p);
const fileUri = (p, isDir) => pathToFileURL(p).href + (isDir && !p.endsWith('/') ? '/' : '');

/* ---------- serving files over mp3nano:// (with Range support so seeking in a song works) ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.lyr': 'text/plain; charset=utf-8', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.wma': 'audio/x-ms-wma', '.amr': 'audio/amr', '.mka': 'audio/x-matroska',
};

async function serveFile(request, file) {
  let st;
  try { st = await fsp.stat(file); } catch (e) { return new Response('Not found', { status: 404 }); }
  if (!st.isFile()) return new Response('Not found', { status: 404 });
  const size = st.size;
  const headers = { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  if (size === 0) return new Response(null, { status: 200, headers: { ...headers, 'Content-Length': '0' } });
  let start = 0, end = size - 1, status = 200;
  const range = request.headers.get('range');
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (m && (m[1] !== '' || m[2] !== '')) {
    if (m[1] === '') start = Math.max(0, size - parseInt(m[2], 10));
    else { start = parseInt(m[1], 10); if (m[2] !== '') end = Math.min(end, parseInt(m[2], 10)); }
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = String(end - start + 1);
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status, headers });
}

function registerProtocol() {
  protocol.handle(SCHEME, async (request) => {
    try {
      const u = new URL(request.url);
      if (u.hostname === 'app') {
        let rel = decodeURIComponent(u.pathname);
        if (rel === '/' || rel === '') rel = '/index.html';
        const file = path.resolve(WEB_ROOT, '.' + rel);
        if (!inside(WEB_ROOT, file)) return new Response('Forbidden', { status: 403 });
        return await serveFile(request, file);
      }
      if (u.hostname === 'docs' || u.hostname === 'cache') return await serveFile(request, resolveUri(request.url));
    } catch (e) { /* fall through */ }
    return new Response('Not found', { status: 404 });
  });
}

/* ---------- window ---------- */
const isTrusted = (e) => !!(e && e.senderFrame && String(e.senderFrame.url).startsWith(SCHEME + '://app/'));
const handle = (channel, fn) => ipcMain.handle(channel, (e, ...args) => {
  if (!isTrusted(e)) throw new Error('Untrusted sender');
  return fn(e, ...args);
});

function openExternal(url) {
  if (/^https?:\/\//i.test(String(url))) shell.openExternal(String(url));
}

function createWindow() {
  win = new BrowserWindow({
    width: 460, height: 840, minWidth: 340, minHeight: 520,
    title: 'MP3 Nano',
    backgroundColor: '#0f0c29',
    autoHideMenuBar: true,
    icon: ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required', // resuming the last song on start, and media keys, are not clicks
      backgroundThrottling: false, // keep the progress timers (and listening stats) accurate while minimised
      devTools: !app.isPackaged || process.env.MP3NANO_DEVTOOLS === '1',
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(SCHEME + '://app/')) { e.preventDefault(); openExternal(url); } });
  win.loadURL(`${SCHEME}://app/`);

  // Give the UI a moment to write the library, resume point and listening stats before the window goes away.
  let closing = false;
  win.on('close', (e) => {
    if (closing || win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
    e.preventDefault();
    closing = true;
    let finished = false;
    const finish = () => { if (finished) return; finished = true; clearTimeout(timer); ipcMain.removeListener('window:closing-done', finish); if (win && !win.isDestroyed()) win.destroy(); };
    const timer = setTimeout(finish, 2500);
    ipcMain.once('window:closing-done', finish);
    win.webContents.send('window:closing');
  });
  win.on('closed', () => { win = null; });
}

/* ---------- IPC: desktop info ---------- */
ipcMain.on('desktop:info', (e) => {
  e.returnValue = {
    version: app.isPackaged ? app.getVersion() : require('../package.json').version,
    platform: process.platform,
    arch: process.arch,
    archLabel: ARCH_LABEL,
    appImage: !!process.env.APPIMAGE,
    docsUri: `${SCHEME}://docs/`,
    cacheUri: `${SCHEME}://cache/`,
  };
});

/* ---------- IPC: files ---------- */
handle('fs:read', async (_e, uri, o = {}) => {
  const p = resolveUri(uri);
  const enc = o.encoding === 'base64' ? 'base64' : 'utf8';
  if (o.position != null || o.length != null) {
    const fh = await fsp.open(p, 'r');
    try {
      const { size } = await fh.stat();
      const pos = Math.max(0, o.position || 0);
      const want = o.length != null ? o.length : Math.max(0, size - pos);
      const buf = Buffer.alloc(Math.max(0, Math.min(want, size - pos)));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      return buf.subarray(0, bytesRead).toString(enc);
    } finally { await fh.close(); }
  }
  return (await fsp.readFile(p)).toString(enc);
});

handle('fs:write', async (_e, uri, data, o = {}) => {
  const p = resolveUri(uri);
  await fsp.mkdir(path.dirname(p), { recursive: true });
  await fsp.writeFile(p, o.encoding === 'base64' ? Buffer.from(String(data), 'base64') : String(data));
});

handle('fs:move', async (_e, from, to) => {
  const a = resolveUri(from), b = resolveUri(to);
  await fsp.mkdir(path.dirname(b), { recursive: true });
  try { await fsp.rename(a, b); } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    // across drives a rename isn't possible: copy, and if the copy fails don't leave a half-written file at the destination
    try { await fsp.copyFile(a, b); } catch (e) { await fsp.unlink(b).catch(() => {}); throw e; }
    await fsp.unlink(a);
  }
});

handle('fs:copy', async (_e, from, to) => {
  const a = resolveUri(from), b = resolveUri(to);
  await fsp.mkdir(path.dirname(b), { recursive: true });
  await fsp.copyFile(a, b, fs.constants.COPYFILE_FICLONE); // instant on filesystems with reflinks, a normal copy elsewhere
});

handle('fs:delete', async (_e, uri, o = {}) => {
  const p = resolveUri(uri);
  let st = null;
  try { st = await fsp.lstat(p); } catch (err) { if (o.idempotent) return; throw err; }
  // Outside the app's own storage only single files are ever removed, never folders.
  if (st.isDirectory()) { if (!inAppStorage(p)) throw new Error('Refusing to delete a folder'); await fsp.rm(p, { recursive: true, force: true }); }
  else await fsp.unlink(p);
});

handle('fs:mkdir', async (_e, uri, o = {}) => {
  await fsp.mkdir(resolveUri(uri), { recursive: !!o.intermediates });
});

handle('fs:readdir', async (_e, uri) => {
  const p = resolveUri(uri);
  const out = [];
  for (const d of await fsp.readdir(p, { withFileTypes: true })) {
    let dir = d.isDirectory();
    if (d.isSymbolicLink()) dir = await fsp.stat(path.join(p, d.name)).then((s) => s.isDirectory(), () => false);
    out.push({ name: d.name, dir });
  }
  return out;
});

handle('fs:info', async (_e, uri) => {
  try {
    const p = resolveUri(uri);
    const st = await fsp.stat(p);
    return { exists: true, isDirectory: st.isDirectory(), size: st.size, modificationTime: st.mtimeMs / 1000, uri };
  } catch (e) { return { exists: false, isDirectory: false, uri }; }
});

// A path inside a folder the user picked, as a file:// uri (directories get a trailing slash).
handle('fs:child', async (_e, dirUri, name, isDir) => fileUri(path.join(resolveUri(dirUri), name), isDir));

/* ---------- IPC: dialogs ---------- */
const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'wma', 'amr', 'mka'];

handle('dialog:pickFiles', async (_e, o = {}) => {
  const r = await dialog.showOpenDialog(win, {
    defaultPath: app.getPath('music'),
    properties: ['openFile', ...(o.multiple ? ['multiSelections'] : [])],
    filters: o.audio ? [{ name: 'Audio', extensions: AUDIO_EXT }, { name: 'All files', extensions: ['*'] }] : [{ name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const assets = [];
  for (const p of r.filePaths) {
    const name = path.basename(p);
    let size = 0;
    try { size = (await fsp.stat(p)).size; } catch (e) { /* listed without a size */ }
    let uri = fileUri(p);
    if (o.copyToCache) {
      // the caller deletes this copy when it is done, so hand it a copy instead of the user's own file
      const clean = name.replace(/[^\w.\- ]+/g, '_');
      // the timestamp prefix is added on top, so a very long file name would pass the 255-byte limit and the copy would fail
      const safe = clean.length > 150 ? clean.slice(0, 120) + path.extname(clean).slice(0, 15) : clean;
      const rel = `picked/${Date.now()}-${assets.length}-${safe}`;
      const dest = path.join(CACHE_ROOT, rel);
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.copyFile(p, dest);
      uri = `${SCHEME}://cache/${rel.split('/').map(encodeURIComponent).join('/')}`;
    }
    assets.push({ uri, name, size, mimeType: '' });
  }
  return assets;
});

handle('dialog:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { defaultPath: app.getPath('music'), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  return fileUri(r.filePaths[0]);
});

const EXT_FOR = { 'application/json': '.json', 'text/plain': '.txt' };
handle('dialog:createFile', async (_e, dirUri, name, mime) => {
  const dir = resolveUri(dirUri);
  const ext = EXT_FOR[mime] || '';
  const safe = String(name).replace(/[\/\\]/g, '_');
  for (let n = 0; n < 1000; n++) {
    const p = path.join(dir, `${safe}${n ? ` (${n})` : ''}${ext}`);
    try { await fsp.writeFile(p, '', { flag: 'wx' }); return fileUri(p); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  throw new Error('Could not create a file name');
});

handle('dialog:message', async (_e, o = {}) => {
  const buttons = o.buttons && o.buttons.length ? o.buttons : [{ text: 'OK' }];
  const cancel = buttons.findIndex((b) => b.style === 'cancel');
  let def = 0;
  buttons.forEach((b, i) => { if (b.style !== 'cancel' && b.style !== 'destructive') def = i; });
  const r = await dialog.showMessageBox(win, {
    type: 'none', title: 'MP3 Nano', message: String(o.title || ''), detail: String(o.message || ''),
    buttons: buttons.map((b) => String(b.text || 'OK')), defaultId: def, cancelId: cancel >= 0 ? cancel : buttons.length - 1, noLink: true,
  });
  return r.response;
});

/* ---------- IPC: network (done here so the UI is not held back by browser cross-origin rules) ---------- */
const inflight = new Map();
handle('net:fetch', async (_e, id, url, o = {}) => {
  if (!/^https?:\/\//i.test(String(url))) throw new Error('Only http(s) addresses are allowed');
  const ctl = new AbortController();
  inflight.set(id, ctl);
  const timer = setTimeout(() => ctl.abort(), 30000);
  try {
    const res = await net.fetch(String(url), { method: o.method || 'GET', headers: o.headers || {}, body: o.body, redirect: 'follow', signal: ctl.signal });
    const body = new Uint8Array(await res.arrayBuffer());
    return { status: res.status, statusText: res.statusText, url: res.url, headers: [...res.headers.entries()], body };
  } finally { clearTimeout(timer); inflight.delete(id); }
});
ipcMain.on('net:abort', (_e, id) => { const c = inflight.get(id); if (c) c.abort(); });

handle('shell:open', async (_e, url) => { openExternal(url); });

/* ---------- IPC: self-update ---------- */
// An AppImage replaces itself in place (the new version runs the next time the app is started). Anything else
// (tar.gz) is saved to the Downloads folder and shown there.
handle('update:install', async (e, o = {}) => {
  const url = String(o.url || '');
  if (!/^https:\/\/github\.com\//i.test(url)) throw new Error('Unexpected download address');
  const name = path.basename(String(o.name || 'MP3-Nano-update')).replace(/[^\w.\- ]+/g, '_');
  const appImage = process.env.APPIMAGE || '';
  let dir = app.getPath('downloads');
  let replace = false;
  if (appImage) {
    try { await fsp.access(path.dirname(appImage), fs.constants.W_OK); await fsp.access(appImage, fs.constants.W_OK); dir = path.dirname(appImage); replace = true; } catch (err) { /* not writable: save to Downloads instead */ }
  }
  await fsp.mkdir(dir, { recursive: true });
  const part = path.join(dir, `.mp3-nano-update-${Date.now()}.part`);
  try {
    const res = await net.fetch(url, { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
    const total = parseInt(res.headers.get('content-length') || '0', 10) || o.size || 0;
    let got = 0;
    const src = Readable.fromWeb(res.body);
    src.on('data', (c) => { got += c.length; if (total > 0 && !e.sender.isDestroyed()) e.sender.send('update:progress', Math.min(1, got / total)); });
    await pipeline(src, fs.createWriteStream(part));
    if (total > 0 && got !== total && !res.headers.get('content-encoding')) throw new Error('Download was incomplete');
    if (/\.AppImage$/i.test(name) || replace) await fsp.chmod(part, 0o755);
    if (replace) {
      await fsp.rename(part, appImage);
      return { mode: 'replaced', path: appImage };
    }
    const [, base, ext = ''] = /^(.*?)((?:\.tar)?\.[^.]+)?$/.exec(name);
    let final = path.join(dir, name);
    for (let n = 1; fs.existsSync(final); n++) final = path.join(dir, `${base} (${n})${ext}`);
    await fsp.rename(part, final);
    shell.showItemInFolder(final);
    return { mode: 'saved', path: final };
  } catch (err) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw err;
  }
});

/* ---------- lifecycle ---------- */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
    fs.mkdirSync(CACHE_ROOT, { recursive: true });
    // leftovers from a restore or picker that was interrupted
    fsp.rm(path.join(CACHE_ROOT, 'picked'), { recursive: true, force: true }).catch(() => {});
    Menu.setApplicationMenu(null);
    registerProtocol();
    createWindow();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
  app.on('window-all-closed', () => app.quit());
}
