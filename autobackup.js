import * as FileSystem from 'expo-file-system';
import { writeAtomic, readJson } from './storage';
import { signature, isEmptyBackup } from './backup';

// Automatic backups.
//
// 1. Inside the app (always on): a rotating set of snapshots in the app's private storage. They protect
//    against mistakes, a bad restore, or a corrupted library file. They are deleted if the app is
//    uninstalled or its data is cleared, so they are not enough on their own.
// 2. In a folder you choose (optional): the same snapshots written to a folder outside the app, which
//    survives uninstalling and is the one to copy to a new phone.
//
// A snapshot is taken when something changed (playlists, favorites, preferences) and at least
// MIN_GAP has passed, or when STALE has passed since the last one (so listening stats get refreshed).
// A blank backup is never written, so good copies are never rotated out by an empty one.
// Before every restore a "before restore" copy of the current data is kept, which is the undo.

const DIR = FileSystem.documentDirectory + 'backups/';
const CFG = FileSystem.documentDirectory + 'autobackup.json';
const MIN_GAP = 3 * 3600 * 1000;
const STALE = 7 * 24 * 3600 * 1000;
const KEEP_AUTO = 8;
const KEEP_PRE = 3;
const KEEP_FOLDER = 10;
const SAF = FileSystem.StorageAccessFramework;
const AUTO_RE = /^mp3-nano-auto-.*\.json$/;

const p2 = (n) => String(n).padStart(2, '0');
export const stamp = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const whenLabel = (ts) => {
  const d = new Date(ts);
  const h = d.getHours() % 12 || 12;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${h}:${p2(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
};

const fresh = () => ({ folderUri: '', folderName: '', lastAt: 0, lastSig: '', folderAt: 0, folderSig: '', error: '' });
let cfg = null;
let busy = null;

const loadCfg = async () => {
  if (cfg) return cfg;
  const d = await readJson(CFG);
  cfg = { ...fresh(), ...(d || {}) };
  return cfg;
};
const saveCfg = async (patch) => {
  cfg = { ...(await loadCfg()), ...patch };
  try { await writeAtomic(CFG, JSON.stringify(cfg)); } catch (e) { /* best effort */ }
  return cfg;
};

export async function getStatus() {
  const c = await loadCfg();
  return { lastAt: c.lastAt, folderName: c.folderName, folderAt: c.folderAt, error: c.error };
}

const ensureDir = () => FileSystem.makeDirectoryAsync(DIR, { intermediates: true }).catch(() => {});

async function prune(prefix, keep) {
  try {
    const names = (await FileSystem.readDirectoryAsync(DIR)).filter((n) => n.startsWith(prefix) && n.endsWith('.json')).sort().reverse();
    for (const n of names.slice(keep)) await FileSystem.deleteAsync(DIR + n, { idempotent: true });
  } catch (e) { /* best effort */ }
}

// Two backups in the same minute get the same name, and Android turns the second into "<name> (1).json". Compared with the
// extension still on, "." sorts after " " and that newer copy would count as the older one and be deleted first.
const base = (n) => n.replace(/\.json$/i, '');

async function pruneFolder(dirUri) {
  try {
    const files = await SAF.readDirectoryAsync(dirUri);
    // a uri with a stray "%" makes decodeURIComponent throw, which used to abort the whole clean-up (the folder then grew forever): decode each one safely
    const dec = (u) => { try { return decodeURIComponent(u); } catch (e) { return u; } };
    const mine = files.map((u) => ({ u, n: dec(u).split(/[\/:]/).pop() })).filter((x) => AUTO_RE.test(x.n)).sort((a, b) => (base(a.n) < base(b.n) ? 1 : base(a.n) > base(b.n) ? -1 : 0)); // newest first
    for (const x of mine.slice(KEEP_FOLDER)) await FileSystem.deleteAsync(x.u, { idempotent: true });
  } catch (e) { /* best effort */ }
}

async function writeFolder(dirUri, name, text) {
  const uri = await SAF.createFileAsync(dirUri, name, 'application/json');
  await FileSystem.writeAsStringAsync(uri, text);
  // read it back: a write that silently produced an empty or short file is worse than a visible error
  const back = await FileSystem.readAsStringAsync(uri);
  if (back.length !== text.length) throw new Error('verify failed');
}

// Takes a snapshot if one is due (or `force`). `backup` is a freshly built backup object.
// Returns { saved: bool, folder: bool|null (null = no folder set), error: string }.
export function runAuto(backup, { force = false } = {}) {
  const run = (busy || Promise.resolve()).then(() => doRun(backup, force), () => doRun(backup, force));
  busy = run.catch(() => {});
  return run;
}

async function doRun(backup, force) {
  const c = await loadCfg();
  const out = { saved: false, folder: c.folderUri ? false : null, error: '' };
  if (isEmptyBackup(backup)) return out;
  const now = Date.now();
  const sig = signature(backup);
  // a last-backup time in the future (the phone's clock was set back) would otherwise block every backup until the clock catches up
  const due = (last, lastSig) => force || !last || last > now || (sig !== lastSig && now - last >= MIN_GAP) || now - last >= STALE;
  const text = JSON.stringify(backup);
  const name = `mp3-nano-auto-${stamp(new Date(now))}`;

  if (due(c.lastAt, c.lastSig)) {
    try {
      await ensureDir();
      await writeAtomic(`${DIR}${name}.json`, text);
      await saveCfg({ lastAt: now, lastSig: sig });
      await prune('mp3-nano-auto-', KEEP_AUTO);
      out.saved = true;
    } catch (e) { out.error = "Couldn't save inside the app"; }
  }

  if (c.folderUri && due(c.folderAt, c.folderSig)) {
    try {
      await writeFolder(c.folderUri, name, text);
      await saveCfg({ folderAt: now, folderSig: sig, error: '' });
      await pruneFolder(c.folderUri);
      out.folder = true;
    } catch (e) {
      out.error = 'Backup folder unavailable. Choose it again';
      await saveCfg({ error: out.error });
    }
  } else if (c.folderUri) out.folder = !c.error; // folder set but not due: its last copy is still current (null is reserved for "no folder set")
  return out;
}

export async function setFolder(uri, name) {
  await saveCfg({ folderUri: uri, folderName: name, folderAt: 0, folderSig: '', error: '' });
}
export async function clearFolder() {
  await saveCfg({ folderUri: '', folderName: '', folderAt: 0, folderSig: '', error: '' });
}

// Safety copy of the current data, taken right before a restore replaces or merges anything.
export async function snapshotBeforeRestore(backup) {
  await ensureDir();
  // seconds are added to the name: two restores within the same minute would otherwise overwrite the first safety copy,
  // which is the one that still holds the data from before either restore
  await writeAtomic(`${DIR}pre-restore-${stamp()}${p2(new Date().getSeconds())}.json`, JSON.stringify(backup));
  await prune('pre-restore-', KEEP_PRE);
}

const TS = /(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})/;

// Snapshots kept inside the app, newest first: [{ name, kind: 'auto' | 'pre', ts, label }]
export async function listSnapshots() {
  try {
    const names = await FileSystem.readDirectoryAsync(DIR);
    return names.filter((n) => /^(mp3-nano-auto|pre-restore)-.*\.json$/.test(n)).map((n) => {
      const m = n.match(TS);
      const ts = m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : 0;
      return { name: n, kind: n.startsWith('pre-') ? 'pre' : 'auto', ts, label: ts ? whenLabel(ts) : n };
    }).sort((a, b) => b.ts - a.ts || (a.name < b.name ? 1 : -1));
  } catch (e) { return []; }
}

export async function readSnapshot(name) {
  if (!/^[\w.-]+\.json$/.test(name)) throw new Error('bad name');
  return FileSystem.readAsStringAsync(DIR + name);
}
