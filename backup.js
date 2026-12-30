// Backup / restore of everything that is NOT the audio files themselves:
// playlists, favorites, listening stats and a few preferences.
//
// Songs inside the app are stored under random internal file names, which differ on every install,
// so a backup describes songs by a portable id (file name + size, the same key the duplicate check
// uses) and restore maps those ids back onto whatever songs are in the library right now.
//
// Format 2 (this file) adds on top of format 1:
//   - a checksum, so a damaged or half-copied file is caught instead of silently restoring garbage
//   - song details (title/artist/album) next to each id, so a song whose file name or size changed
//     (re-tagged, re-encoded, renamed) is still matched by title + artist
//   - merge mode, which adds to the current data instead of replacing it
//   - "pending" items: playlist entries and favorites for songs that aren't in the library yet, which
//     the app fills in by itself once those songs are added
// Format 1 files are still read.

import { normKey } from './dedupe';
import { SORTS } from './order';
import { collapseTracks, identity, seedYears } from './statsmerge';

export const FORMAT = 2;
const REPEATS = ['off', 'all', 'one'];
const RATES = [0.75, 1, 1.25, 1.5, 2];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const num = (v) => (typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0);
const str = (v) => (typeof v === 'string' ? v.slice(0, 300) : '');

export const songId = (t) => normKey(t && t.key) || `n:${normKey((t && t.name) || '')}|${normKey((t && t.artist) || '')}`;

// Looser identity used when the exact id isn't found: same title and same (non-empty) artist.
const metaKey = (m) => {
  const n = normKey(m && m.name), a = normKey(m && m.artist);
  return n && a ? `${n}|${a}` : '';
};

// FNV-1a: tiny, dependency-free, plenty to catch truncation or bit-rot (it is not a security feature).
export const checksum = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${h.toString(16).padStart(8, '0')}-${s.length}`;
};

const bodyOf = (b) => JSON.stringify({ prefs: b.prefs, songs: b.songs, favorites: b.favorites, playlists: b.playlists, stats: b.stats, folders: b.folders });

// Changes whenever playlists, favorites or preferences change (but not for every second of listening).
export const signature = (b) => checksum(JSON.stringify({ prefs: b.prefs, favorites: b.favorites, playlists: b.playlists, n: Object.keys(b.songs || {}).length }));

// Nothing worth keeping in it: used so an automatic backup never rotates good copies out for a blank one.
export const isEmptyBackup = (b) => !(b.playlists && b.playlists.length) && !(b.favorites && b.favorites.length) && !(b.stats && b.stats.totalMs > 0);

// Merge stat entries that end up under the same id (e.g. the same song played from two copies).
function addTrackStats(into, id, t) {
  const a = Object.prototype.hasOwnProperty.call(into, id) ? into[id] : null; // own keys only: an id like "constructor" must not hit Object.prototype
  if (!a) { into[id] = { ...t }; return; }
  a.ms += t.ms; a.plays += t.plays;
  if ((t.last || 0) > (a.last || 0)) { a.last = t.last; a.name = t.name; a.artist = t.artist; a.album = t.album; }
}

function cleanStats(s) {
  const out = { v: 1, since: num(s && s.since) || Date.now(), totalMs: num(s && s.totalMs), plays: num(s && s.plays), days: {}, tracks: {} };
  const days = (s && s.days) || {};
  for (const k of Object.keys(days)) if (DAY.test(k) && num(days[k]) > 0) out.days[k] = num(days[k]);
  out.tracks = cleanTracks(s && s.tracks);
  out.years = {};
  const years = seedYears(s);
  for (const k of Object.keys(years)) if (/^\d{4}$/.test(k) && years[k]) out.years[k] = { plays: num(years[k].plays), tracks: cleanTracks(years[k].tracks) };
  return out;
}

function cleanTracks(src) {
  const out = {};
  const tr = src || {};
  for (const id of Object.keys(tr)) {
    const t = tr[id] || {};
    const c = { name: str(t.name) || 'Unknown', artist: str(t.artist), album: str(t.album), ms: num(t.ms), plays: num(t.plays) };
    if (num(t.last)) c.last = num(t.last);
    if (c.ms > 0 || c.plays > 0) out[id] = c;
  }
  return out;
}

// Re-key stat entries: ids that `map` knows are replaced, others are kept as they are.
function rekeyStats(stats, map) {
  const s = cleanStats(stats);
  const rekey = (src) => {
    const tracks = {};
    for (const id of Object.keys(src)) addTrackStats(tracks, Object.prototype.hasOwnProperty.call(map, id) && map[id] ? map[id] : id, src[id]);
    return collapseTracks(tracks).tracks; // one entry per song
  };
  const years = {};
  for (const k of Object.keys(s.years)) years[k] = { plays: s.years[k].plays, tracks: rekey(s.years[k].tracks) };
  return { ...s, tracks: rekey(s.tracks), years };
}

// Combine two sets of stats without double counting: if both contain the same day or song (e.g. you
// restore your own backup onto the phone it came from) the larger figure wins instead of the sum.
export function mergeStats(a, b) {
  const x = cleanStats(a), y = cleanStats(b);
  const days = { ...x.days };
  for (const k of Object.keys(y.days)) days[k] = Math.max(days[k] || 0, y.days[k]);
  const tracks = mergeTracks(x.tracks, y.tracks);
  const sumOf = (t) => Object.values(t).reduce((p, v) => p + v.plays, 0);
  const years = {};
  for (const k of new Set([...Object.keys(x.years), ...Object.keys(y.years)])) {
    const a = x.years[k] || { plays: 0, tracks: {} }, b = y.years[k] || { plays: 0, tracks: {} };
    const t = mergeTracks(a.tracks, b.tracks);
    years[k] = { plays: Math.max(a.plays, b.plays, sumOf(t)), tracks: t };
  }
  const sumDays = Object.values(days).reduce((p, v) => p + v, 0);
  return { v: 1, since: Math.min(x.since, y.since), totalMs: Math.max(x.totalMs, y.totalMs, sumDays), plays: Math.max(x.plays, y.plays, sumOf(tracks)), days, tracks, years };
}

function mergeTracks(first, second) {
  const a = collapseTracks(first).tracks, b = collapseTracks(second).tracks; // one entry per song on each side first
  const tracks = { ...a };
  const byIdent = new Map();
  for (const id of Object.keys(tracks)) { const k = identity(tracks[id]); if (k) byIdent.set(k, id); }
  for (const id of Object.keys(b)) {
    const t = b[id];
    const k = identity(t);
    const at = Object.prototype.hasOwnProperty.call(tracks, id) ? id : (k && byIdent.get(k)) || null; // same id (own keys only: an id like "constructor" must not hit Object.prototype), or the same song under another id
    if (!at) { tracks[id] = t; if (k) byIdent.set(k, id); continue; }
    const c = tracks[at];
    const newer = (t.last || 0) > (c.last || 0) ? t : c;
    tracks[at] = { ...c, name: newer.name, artist: newer.artist, album: newer.album, ms: Math.max(c.ms, t.ms), plays: Math.max(c.plays, t.plays) };
    const last = Math.max(c.last || 0, t.last || 0);
    if (last) tracks[at].last = last;
  }
  return tracks;
}

export function buildBackup({ tracks = [], playlists = [], prefs = {}, stats = null, folderNames = [], appVersion = '' }) {
  const idByUri = {};
  const songs = {};
  for (const t of tracks) {
    const id = songId(t);
    idByUri[t.uri] = id;
    songs[id] = { name: str(t.name), artist: str(t.artist), album: str(t.album) };
  }
  const b = {
    app: 'mp3-nano',
    format: FORMAT,
    appVersion: String(appVersion || ''),
    exportedAt: new Date().toISOString(),
    prefs: { repeat: prefs.repeat, rate: prefs.rate, autoSync: prefs.autoSync, az: prefs.sort === 'title', sort: prefs.sort }, // az: for older versions of the app
    songs, // id -> title/artist/album: lets restore match renamed files, and keeps the file readable
    favorites: tracks.filter((t) => t.fav).map(songId),
    playlists: playlists.map((p) => ({ id: p.id, name: p.name, songs: (p.uris || []).map((u) => idByUri[u]).filter(Boolean) })),
    stats: rekeyStats(stats, idByUri),
    folders: (folderNames || []).map(str).filter(Boolean), // names only (informational): folder access can't move between installs
  };
  b.checksum = checksum(bodyOf(b));
  return b;
}

// Text of a backup file -> { ok: true, backup } or { ok: false, error }.
export function parseBackup(text) {
  let b;
  try { b = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return { ok: false, error: "That file isn't a valid backup" }; }
  if (!b || b.app !== 'mp3-nano' || typeof b.format !== 'number') return { ok: false, error: "That isn't an MP3 Nano backup" };
  if (b.format > FORMAT) return { ok: false, error: 'This backup is from a newer version of the app' };
  if (typeof b.checksum === 'string' && b.checksum !== checksum(bodyOf(b))) return { ok: false, error: 'This backup file is damaged (its checksum does not match). Try an older backup.' };
  return { ok: true, backup: b };
}

// A short description of a parsed backup for confirmation dialogs.
export function describeBackup(b) {
  const pls = Array.isArray(b.playlists) ? b.playlists.filter((p) => p && typeof p.name === 'string' && p.name.trim()) : [];
  const favs = Array.isArray(b.favorites) ? b.favorites.length : 0;
  const t = b.stats && b.stats.totalMs > 0;
  return { playlists: pls.length, favorites: favs, stats: !!t, date: b.exportedAt ? new Date(b.exportedAt) : null };
}

// How many distinct songs a pending-items object still waits for.
export function pendingCount(p) {
  if (!p) return 0;
  const ids = new Set();
  for (const id of Array.isArray(p.favorites) ? p.favorites : []) ids.add(id);
  for (const pl of Array.isArray(p.playlists) ? p.playlists : []) for (const id of Array.isArray(pl.songs) ? pl.songs : []) ids.add(id);
  return ids.size;
}

// Combines two pending records, so merging another backup doesn't forget songs an earlier one is still waiting for.
export function mergePending(a, b) {
  if (!a || !b) return b || a || null;
  const byName = new Map();
  for (const p of [...(a.playlists || []), ...(b.playlists || [])]) {
    const k = p.name.toLowerCase();
    const have = byName.get(k);
    byName.set(k, { name: have ? have.name : p.name, songs: [...new Set([...(have ? have.songs : []), ...p.songs])] });
  }
  return {
    ...b,
    createdAt: Math.max(num(a.createdAt), num(b.createdAt)),
    songs: { ...a.songs, ...b.songs },
    favorites: [...new Set([...(a.favorites || []), ...(b.favorites || [])])],
    playlists: [...byName.values()],
  };
}

// Works out what restoring `backup` would do for the songs in `tracks`. Pure: changes nothing.
//
// opts.mode      'replace' (default): playlists/favorites/stats/preferences become what the backup says.
//                'merge': the backup is added to what is there (playlists with the same name are
//                         combined, favorites are added, stats keep the larger figures, preferences untouched).
// opts.parts     { playlists, favorites, stats, prefs } booleans, all true by default.
// opts.current   { favUris, playlists, stats }: the data as it is now (needed for merge).
// opts.onlyExistingPlaylists  only fill songs into playlists that already exist (used for pending items,
//                so a playlist you deleted isn't brought back).
export function applyBackup(backup, tracks, opts = {}) {
  const merge = opts.mode === 'merge';
  const parts = { playlists: true, favorites: true, stats: true, prefs: true, ...(opts.parts || {}) };
  const cur = opts.current || {};
  const meta = backup.songs && typeof backup.songs === 'object' ? backup.songs : {};

  const byId = new Map();
  const byMeta = new Map();
  for (const t of tracks) {
    const id = songId(t);
    if (!byId.has(id)) byId.set(id, t.uri);
    const mk = metaKey(t);
    if (mk && !byMeta.has(mk)) byMeta.set(mk, t.uri);
  }
  let byTitle = 0;
  const resolved = new Map();
  const resolve = (sid) => {
    if (resolved.has(sid)) return resolved.get(sid);
    let u = byId.get(sid) || null;
    if (!u) {
      const mk = metaKey(meta[sid]);
      u = (mk && byMeta.get(mk)) || null;
      if (u) byTitle++;
    }
    resolved.set(sid, u);
    return u;
  };

  const missing = new Set();
  const favIds = (Array.isArray(backup.favorites) ? backup.favorites : []).filter((x) => typeof x === 'string');
  const curFav = new Set(cur.favUris || []);

  // favorites
  let favUris = null, favAdded = 0;
  const pendFav = [];
  if (parts.favorites) {
    const r = new Set();
    for (const id of favIds) { const u = resolve(id); if (u) r.add(u); else { missing.add(id); pendFav.push(id); } }
    favUris = merge ? new Set([...curFav, ...r]) : r;
    for (const u of r) if (!curFav.has(u)) favAdded++;
  }

  // playlists
  let playlists = null, plAdded = 0, plSongsAdded = 0;
  const pendPl = [];
  if (parts.playlists) {
    const out = merge ? (cur.playlists || []).map((p) => ({ ...p, uris: [...(p.uris || [])] })) : [];
    const byName = new Map(out.map((p) => [p.name.toLowerCase(), p]));
    const usedIds = new Set(out.map((p) => p.id));
    const usedNames = new Set(byName.keys());
    let seq = 0;
    for (const p of Array.isArray(backup.playlists) ? backup.playlists : []) {
      if (!p || typeof p.name !== 'string' || !p.name.trim()) continue;
      const base = p.name.trim().slice(0, 80);
      const existing = merge ? byName.get(base.toLowerCase()) : null;
      if (!existing && opts.onlyExistingPlaylists) continue;
      const uris = [];
      const lost = [];
      for (const sid of Array.isArray(p.songs) ? p.songs : []) {
        if (typeof sid !== 'string') continue;
        const u = resolve(sid);
        if (!u) { missing.add(sid); lost.push(sid); continue; }
        if (!uris.includes(u)) uris.push(u);
      }
      if (existing) {
        if (lost.length) pendPl.push({ name: existing.name, songs: lost });
        for (const u of uris) if (!existing.uris.includes(u)) { existing.uris.push(u); plSongsAdded++; }
        continue;
      }
      let name = base;
      for (let n = 2; usedNames.has(name.toLowerCase()); n++) name = `${base.slice(0, 70)} (${n})`;
      usedNames.add(name.toLowerCase());
      // waiting songs are filled in by playlist name, so record the final one ("Mix (2)", not "Mix")
      if (lost.length) pendPl.push({ name, songs: lost });
      let id = typeof p.id === 'string' && p.id ? p.id : 'pl_' + Date.now() + '_' + (seq++);
      while (usedIds.has(id)) id += '_';
      usedIds.add(id);
      const pl = { id, name, uris };
      out.push(pl);
      byName.set(name.toLowerCase(), pl);
      plAdded++; plSongsAdded += uris.length;
    }
    playlists = out;
  }

  // preferences (replace only: merging someone else's playback settings into yours makes no sense)
  const pr = backup.prefs || {};
  const prefs = {};
  if (parts.prefs && !merge) {
    if (REPEATS.includes(pr.repeat)) prefs.repeat = pr.repeat;
    if (RATES.includes(pr.rate)) prefs.rate = pr.rate;
    if (typeof pr.autoSync === 'boolean') prefs.autoSync = pr.autoSync;
    if (SORTS.some((x) => x.id === pr.sort)) prefs.sort = pr.sort;
    else if (typeof pr.az === 'boolean') prefs.sort = pr.az ? 'title' : 'custom';
  }

  // stats
  let stats = null;
  if (parts.stats && backup.stats) {
    const map = {};
    const ids = [backup.stats, ...Object.values(backup.stats.years || {})].flatMap((o) => Object.keys((o && o.tracks) || {}));
    for (const id of ids) { const u = resolve(id); if (u) map[id] = u; }
    stats = rekeyStats(backup.stats, map);
    if (merge) stats = mergeStats(cur.stats || null, stats);
  }

  // what is still waiting for songs that aren't in the library: playlist entries, favorites, and their titles
  let pending = null;
  if (pendFav.length || pendPl.length) {
    const songs = {};
    for (const id of pendFav) if (meta[id]) songs[id] = meta[id];
    for (const pl of pendPl) for (const id of pl.songs) if (meta[id]) songs[id] = meta[id];
    // a pending record being filled in keeps its original age, otherwise every partial fill would restart the 60-day clock
    const born = backup.kind === 'pending' && num(backup.createdAt) ? num(backup.createdAt) : Date.now();
    pending = { app: 'mp3-nano', format: FORMAT, kind: 'pending', createdAt: born, songs, favorites: [...new Set(pendFav)], playlists: pendPl };
  }

  return {
    favUris, playlists, prefs, stats, pending,
    favCount: favUris ? favUris.size : 0,
    playlistCount: playlists ? playlists.length : 0,
    missingSongs: missing.size,
    matchedByTitle: byTitle,
    added: { favorites: favAdded, playlists: plAdded, playlistSongs: plSongsAdded },
  };
}
