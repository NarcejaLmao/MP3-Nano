// Custom (drag to reorder) order for lists that are built from the library: the folder / artist / album lists,
// the songs inside one of them, and Favorites. Only the ids are saved; anything not in the saved order
// (a newly added song or folder) keeps its usual place after the ordered ones.
export function applyOrder(list, ids, idOf) {
  if (!ids || !ids.length) return list;
  const rank = new Map(ids.map((id, n) => [id, n]));
  const at = (x) => (rank.has(idOf(x)) ? rank.get(idOf(x)) : ids.length);
  return [...list].sort((a, b) => at(a) - at(b)); // stable: unranked items keep their order
}
