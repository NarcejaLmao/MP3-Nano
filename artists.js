// Splits a song's artist tag into individual artists, so "A feat. B" shows up under both A and B
// instead of creating a merged "A feat. B" artist. The song's own tag is never changed.

// Names that contain a separator but are ONE artist. Compared case-insensitively.
const KEEP = [
  'ac/dc', 'tyler, the creator', 'earth, wind & fire', 'earth, wind and fire', 'simon & garfunkel',
  'hall & oates', 'crosby, stills, nash & young', 'crosby, stills & nash', 'florence + the machine',
  'mumford & sons', 'panic! at the disco', 'sly & the family stone', 'kool & the gang',
  'bob marley & the wailers', 'tom petty & the heartbreakers', 'echo & the bunnymen',
  'brooks & dunn', 'big & rich', 'the mamas & the papas', 'belle & sebastian', 'iron & wine',
  'of monsters and men', 'matt & kim', 'angus & julia stone', 'bell biv devoe', 'k.d. lang',
];

// ";" and "/" (with or without spaces) always split. The rest only split between words.
// An "x" right before another joining word is part of a name ("Lil Nas X feat. B"), not a separator.
const SEP = /\s*[;\/]\s*|\s*,\s+|\s+(?:feat\.?|ft\.?|featuring|with|vs\.?)\s+|\s+x(?!\s+(?:(?:&|and|feat\.?|ft\.?|featuring|with|vs\.?)\s|\(\s*(?:feat|ft|featuring|with)\b))\s+|\s+&\s+|\s+and\s+|\s*\(\s*(?:feat\.?|ft\.?|featuring|with)\s+/i;

// "(feat. B)" loses its brackets before splitting. Other brackets are part of the name ("Phoenix (FR)", "(G)I-DLE").
const FEAT_GROUP = /\(\s*((?:feat\.?|ft\.?|featuring|with)\s+(?:[^()]|\([^()]*\))*)\)/gi;

// Trims separators from the ends, and any bracket left without its partner.
const clean = (s) => {
  let v = s.replace(/^[\s,;&]+|[\s,;&]+$/g, '');
  if (!v.includes(')')) v = v.replace(/[\s(]+/g, (m, i, all) => (i === 0 || i + m.length === all.length ? '' : m));
  if (!v.includes('(')) v = v.replace(/^[\s)]+|[\s)]+$/g, '');
  return v.trim();
};

export function splitArtists(raw) {
  const full = String(raw || '').trim();
  if (!full) return [];
  const out = [];
  const seen = new Set();
  const add = (n) => {
    const v = clean(n);
    // a joining word left over next to a protected name is not an artist
    if (!v || /^(feat\.?|ft\.?|featuring|vs\.?)$/i.test(v)) return;
    const k = v.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(v); }
  };
  // protect known single artists by pulling them out first
  let rest = full;
  const lower = () => rest.toLowerCase();
  // only a whole name counts: "Matt & Kim" must not be cut out of "Matt & Kimberly"
  const inWord = (c) => !!c && (c.toLowerCase() !== c.toUpperCase() || (c >= '0' && c <= '9'));
  KEEP.forEach((name) => {
    let i = lower().indexOf(name);
    while (i >= 0) {
      const end = i + name.length;
      if (inWord(rest[i - 1]) || inWord(rest[end])) { i = lower().indexOf(name, i + 1); continue; }
      add(rest.slice(i, end));
      rest = rest.slice(0, i) + ' ; ' + rest.slice(end);
      i = lower().indexOf(name);
    }
  });
  rest.replace(FEAT_GROUP, ' $1 ').split(SEP).forEach(add);
  return out.length ? out : [full];
}
