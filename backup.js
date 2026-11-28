// Backup / restore of everything that is NOT the audio files themselves:
// playlists, favorites, listening stats and a few preferences.
//
// Songs inside the app are stored under random internal file names, which differ on every install,
// so a backup describes songs by a portable id (file name + size, the same key the duplicate check
// uses) and restore maps those ids back onto whatever songs are in the library right now.

import { normKey } from './dedupe';

export const FORMAT = 1;
const REPEATS = ['off', 'all', 'one'];
const RATES = [0.75, 1, 1.25, 1.5, 2];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
const str = (v) => (typeof v === 'string' ? v.slice(0, 300) : '');

export const songId = (t) => normKey(t && t.key) || `n:${normKey((t && t.name) || '')}|${normKey((t && t.artist) || '')}`;

// Merge stat entries that end up under the same id (e.g. the same song played from two copies).
function addTrackStats(into, id, t) {
  const a = into[id];
  if (!a) { into[id] = { ...t }; return; }
  a.ms += t.ms; a.plays += t.plays;
  if ((t.last || 0) > (a.last || 0)) { a.last = t.last; a.name = t.name; a.artist = t.artist; a.album = t.album; }
}

function cleanStats(s) {
  const out = { v: 1, since: num(s && s.since) || Date.now(), totalMs: num(s && s.totalMs), plays: num(s && s.plays), days: {}, tracks: {} };
  const days = (s && s.days) || {};
  for (const k of Object.keys(days)) if (DAY.test(k) && num(days[k]) > 0) out.days[k] = num(days[k]);
  const tr = (s && s.tracks) || {};
  for (const id of Object.keys(tr)) {
    const t = tr[id] || {};
    const c = { name: str(t.name) || 'Unknown', artist: str(t.artist), album: str(t.album), ms: num(t.ms), plays: num(t.plays) };
    if (num(t.last)) c.last = num(t.last);
    if (c.ms > 0 || c.plays > 0) out.tracks[id] = c;
  }
  return out;
}

// Re-key stat entries: ids that `map` knows are replaced, others are kept as they are.
function rekeyStats(stats, map) {
  const s = cleanStats(stats);
  const tracks = {};
  for (const id of Object.keys(s.tracks)) addTrackStats(tracks, map[id] || id, s.tracks[id]);
  return { ...s, tracks };
}

export function buildBackup({ tracks = [], playlists = [], prefs = {}, stats = null, appVersion = '' }) {
  const idByUri = {};
  const songs = {};
  for (const t of tracks) {
    const id = songId(t);
    idByUri[t.uri] = id;
    songs[id] = { name: str(t.name), artist: str(t.artist) };
  }
  return {
    app: 'mp3-nano',
    format: FORMAT,
    appVersion: String(appVersion || ''),
    exportedAt: new Date().toISOString(),
    prefs: { repeat: prefs.repeat, rate: prefs.rate, autoSync: prefs.autoSync, az: prefs.az },
    songs, // id -> title/artist, only so the file is readable
    favorites: tracks.filter((t) => t.fav).map(songId),
    playlists: playlists.map((p) => ({ id: p.id, name: p.name, songs: (p.uris || []).map((u) => idByUri[u]).filter(Boolean) })),
    stats: rekeyStats(stats, idByUri),
  };
}

// Text of a backup file -> { ok: true, backup } or { ok: false, error }.
export function parseBackup(text) {
  let b;
  try { b = JSON.parse(text); } catch (e) { return { ok: false, error: "That file isn't a valid backup" }; }
  if (!b || b.app !== 'mp3-nano' || typeof b.format !== 'number') return { ok: false, error: "That isn't an MP3 Nano backup" };
  if (b.format > FORMAT) return { ok: false, error: 'This backup is from a newer version of the app' };
  return { ok: true, backup: b };
}

// Works out what restoring `backup` would do for the songs in `tracks`. Pure: changes nothing.
export function applyBackup(backup, tracks) {
  const uriById = {};
  for (const t of tracks) if (!(songId(t) in uriById)) uriById[songId(t)] = t.uri;

  const favIds = Array.isArray(backup.favorites) ? backup.favorites : [];
  const favUris = new Set(favIds.map((id) => uriById[id]).filter(Boolean));

  const missing = new Set();
  const usedNames = new Set();
  const usedIds = new Set();
  const playlists = [];
  for (const p of Array.isArray(backup.playlists) ? backup.playlists : []) {
    if (!p || typeof p.name !== 'string' || !p.name.trim()) continue;
    let name = p.name.trim().slice(0, 80);
    for (let n = 2; usedNames.has(name.toLowerCase()); n++) name = `${p.name.trim().slice(0, 70)} (${n})`;
    usedNames.add(name.toLowerCase());
    let id = typeof p.id === 'string' && p.id ? p.id : 'pl_' + Date.now() + '_' + playlists.length;
    while (usedIds.has(id)) id += '_';
    usedIds.add(id);
    const uris = [];
    for (const sid of Array.isArray(p.songs) ? p.songs : []) {
      const u = uriById[sid];
      if (!u) { missing.add(sid); continue; }
      if (!uris.includes(u)) uris.push(u);
    }
    playlists.push({ id, name, uris });
  }
  for (const sid of favIds) if (!uriById[sid]) missing.add(sid);

  const pr = backup.prefs || {};
  const prefs = {};
  if (REPEATS.includes(pr.repeat)) prefs.repeat = pr.repeat;
  if (RATES.includes(pr.rate)) prefs.rate = pr.rate;
  if (typeof pr.autoSync === 'boolean') prefs.autoSync = pr.autoSync;
  if (typeof pr.az === 'boolean') prefs.az = pr.az;

  return {
    favUris, playlists, prefs,
    stats: backup.stats ? rekeyStats(backup.stats, uriById) : null,
    favCount: favUris.size,
    playlistCount: playlists.length,
    missingSongs: missing.size,
  };
}
