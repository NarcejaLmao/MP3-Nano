// Custom (drag to reorder) order for lists that are built from the library: the folder / artist / album lists,
// the songs inside one of them, and Favorites. Only the ids are saved; anything not in the saved order
// (a newly added song or folder) keeps its usual place after the ordered ones.
export function applyOrder(list, ids, idOf) {
  if (!ids || !ids.length) return list;
  const rank = new Map(ids.map((id, n) => [id, n]));
  const at = (x) => (rank.has(idOf(x)) ? rank.get(idOf(x)) : ids.length);
  return [...list].sort((a, b) => at(a) - at(b)); // stable: unranked items keep their order
}

// The choices in the Sort menu. 'custom' is the person's own (dragged) order.
export const SORTS = [
  { id: 'custom', label: 'Custom order' },
  { id: 'title', label: 'Title (A–Z)', group: 'Name (A–Z)' },
  { id: 'artist', label: 'Artist' },
  { id: 'album', label: 'Album' },
  { id: 'newest', label: 'Release date (newest)' },
  { id: 'oldest', label: 'Release date (oldest)' },
  { id: 'added', label: 'Recently added' },
];
export const sortLabel = (id) => (SORTS.find((x) => x.id === id) || SORTS[0]).label;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }); // "Track 2" comes before "Track 10"
const text = (a, b) => (!a) - (!b) || collator.compare(a || '', b || ''); // blank goes last
const year = (a, b, dir) => (!a) - (!b) || dir * ((a || 0) - (b || 0)); // unknown year goes last either way
// imported songs are stored as "<time added>_<n>.<ext>", playlists have ids "pl_<time created>"
export const addedAt = (s) => Number((String(s).match(/(?:^|\/|pl_)(\d{10,})[^/]*$/) || [])[1]) || 0;

export function sortSongs(list, mode) {
  const name = (a, b) => text(a.name, b.name);
  const by = {
    title: name,
    artist: (a, b) => text(a.artist, b.artist) || text(a.album, b.album) || name(a, b),
    album: (a, b) => text(a.album, b.album) || name(a, b),
    newest: (a, b) => year(a.year, b.year, -1) || name(a, b),
    oldest: (a, b) => year(a.year, b.year, 1) || name(a, b),
    added: (a, b) => addedAt(b.uri) - addedAt(a.uri),
  }[mode];
  return by ? [...list].sort(by) : list;
}

// Folder / artist / album / playlist rows. Choices that mean nothing for a list fall back to the name.
export function sortGroups(list, mode) {
  if (mode === 'custom') return list;
  const name = (a, b) => text(a.gkey, b.gkey);
  const by = {
    artist: (a, b) => text(a.by, b.by) || name(a, b),
    newest: (a, b) => year(a.newest, b.newest, -1) || name(a, b),
    oldest: (a, b) => year(a.oldest, b.oldest, 1) || name(a, b),
    added: (a, b) => (b.added || 0) - (a.added || 0) || name(a, b),
  }[mode] || name;
  return [...list].sort(by);
}
