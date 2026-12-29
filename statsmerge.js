// One entry per song in the listening stats.
//
// Stats are stored per file (the player's track id is the file's internal path), so the same song can end up
// under several ids: it was removed and added again, restored on another install, or the library held two
// copies. A song's identity here is its title + artist (case-insensitive). Entries with the same identity
// are collapsed into one: listening time and play counts are added together, the most recently played
// entry keeps its id and display details. Entries without a real title ("Unknown") or without an artist
// are never merged, since they could be different songs (two untagged "Intro" files from different albums
// would otherwise be counted as one song, with their time and plays added together).

import { normKey } from './dedupe';

export const identity = (t) => {
  const n = normKey(t && t.name), a = normKey(t && t.artist);
  return !n || n === 'unknown' || !a ? '' : `${n}|${a}`;
};

const n0 = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);

// Listening per calendar year: { "2026": { plays, tracks: { id: {...} } } }. Stats saved before this existed have no
// `years`. If all of their listening happened in one year, the all-time numbers are that year's numbers; if it spans
// several years there is no way to tell which song was played when, so nothing is guessed.
export function seedYears(s) {
  if (s && s.years && typeof s.years === 'object') return s.years;
  const ys = [...new Set(Object.keys((s && s.days) || {}).map((k) => k.slice(0, 4)))];
  if (ys.length !== 1) return {};
  const tracks = {};
  for (const [id, t] of Object.entries((s && s.tracks) || {})) tracks[id] = { ...t };
  return { [ys[0]]: { plays: n0(s.plays), tracks } };
}

// tracks: { id: { name, artist, album, ms, plays, last? } }, prefer: an id that should survive if it is in a group.
// Returns { tracks, idMap: { removedId: keptId }, merged: number }. Does not modify its input.
export function collapseTracks(tracks, prefer) {
  const src = tracks || {};
  const ids = Object.keys(src).sort((a, b) => (a === prefer ? -1 : b === prefer ? 1 : 0) || n0(src[b] && src[b].last) - n0(src[a] && src[a].last) || n0(src[b] && src[b].ms) - n0(src[a] && src[a].ms));
  const out = {}, byIdent = new Map(), idMap = {};
  let merged = 0;
  for (const id of ids) {
    const t = src[id] || {};
    const ident = identity(t);
    const into = ident ? byIdent.get(ident) : null;
    if (!into) {
      out[id] = { ...t };
      if (ident) byIdent.set(ident, id);
      continue;
    }
    const a = out[into];
    a.ms = n0(a.ms) + n0(t.ms);
    a.plays = n0(a.plays) + n0(t.plays);
    const last = Math.max(n0(a.last), n0(t.last));
    if (last) a.last = last;
    idMap[id] = into;
    merged++;
  }
  return { tracks: out, idMap, merged };
}
