// Duplicate protection for the song library.
//
// Two songs are "the same" when they share a source/copy URI or the same key (file name + size,
// compared case-insensitively). Used both when importing (so a duplicate is never added) and when
// loading the saved library (so a library that already has duplicates is cleaned up).

export const normKey = (k) => String(k || '').trim().toLowerCase();

export const makeKey = (name, size) => normKey(`${name}:${size || 0}`);

// Collapses a list of tracks so every song appears once. The first copy wins, favorites are merged.
// Returns:
//   tracks  - the de-duplicated list (original order kept)
//   uriMap  - { droppedUri: keptUri } so playlists / resume info can be re-pointed
//   dropped - the removed entries (their files can be deleted)
export function dedupeTracks(list) {
  const kept = [];
  const byUri = new Map();
  const byKey = new Map();
  const uriMap = {};
  const dropped = [];
  for (const t of list || []) {
    if (!t || !t.uri) continue;
    const k = t.key ? normKey(t.key) : '';
    const at = byUri.has(t.uri) ? byUri.get(t.uri) : (k && byKey.has(k) ? byKey.get(k) : -1);
    if (at >= 0) {
      if (t.fav && !kept[at].fav) kept[at] = { ...kept[at], fav: true };
      if (t.uri !== kept[at].uri) { uriMap[t.uri] = kept[at].uri; dropped.push(t); }
      continue;
    }
    byUri.set(t.uri, kept.length);
    if (k) byKey.set(k, kept.length);
    kept.push(t);
  }
  return { tracks: kept, uriMap, dropped };
}

// Is this incoming file already in the library (or already seen earlier in the same batch)?
export function makeSeen(tracks) {
  const keys = new Set();
  const srcs = new Set();
  for (const t of tracks || []) {
    if (t.key) keys.add(normKey(t.key));
    if (t.src) srcs.add(t.src);
  }
  return {
    has: (key, src) => keys.has(normKey(key)) || (!!src && srcs.has(src)),
    add: (key, src) => { keys.add(normKey(key)); if (src) srcs.add(src); },
  };
}
