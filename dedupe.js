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
      if (t.uri !== kept[at].uri) {
        // remember the dropped copy's URI too, so a later entry with that same URI (and no key) is recognised as a duplicate
        // instead of being kept and left pointing at a file that is about to be deleted
        byUri.set(t.uri, at);
        if (!(t.uri in uriMap)) { uriMap[t.uri] = kept[at].uri; dropped.push(t); }
      }
      continue;
    }
    byUri.set(t.uri, kept.length);
    if (k) byKey.set(k, kept.length);
    kept.push(t);
  }
  return { tracks: kept, uriMap, dropped };
}

// Same source URI regardless of how it is percent-encoded or cased.
export const normSrc = (u) => {
  let v = String(u || '');
  try { v = decodeURIComponent(v); } catch (e) { /* keep as is */ }
  return v.trim().toLowerCase();
};

// Is this incoming file already in the library (or already seen earlier in the same batch)?
//   has(key, src)   - by name+size key or by source URI (the cheap check, before copying)
//   hasFp(fp)       - by name + the REAL size of the copied file (the safety net after copying, when the size
//                     Android reported while scanning was missing or different, so the key above could not match)
export function makeSeen(tracks) {
  const keys = new Set();
  const srcs = new Set();
  const fps = new Set();
  for (const t of tracks || []) {
    if (t.key) { keys.add(normKey(t.key)); fps.add(normKey(t.key)); }
    if (t.fp) fps.add(normKey(t.fp));
    if (t.src) srcs.add(normSrc(t.src));
  }
  return {
    has: (key, src) => (!!normKey(key) && keys.has(normKey(key))) || (!!src && srcs.has(normSrc(src))),
    add: (key, src) => { if (normKey(key)) keys.add(normKey(key)); if (src) srcs.add(normSrc(src)); }, // must NOT touch fps: the file is registered there only after it has been copied and checked, otherwise its own key (same name + size) makes it look like a duplicate of itself // an empty key must never be stored, or every later file with no key would look like a duplicate
    hasFp: (fp) => !!fp && fps.has(normKey(fp)),
    addFp: (fp) => { if (fp) fps.add(normKey(fp)); },
  };
}
