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
const SEP = /\s*[;\/]\s*|\s*,\s+|\s+(?:feat\.?|ft\.?|featuring|with|vs\.?|x)\s+|\s+&\s+|\s+and\s+|\s*\(\s*(?:feat\.?|ft\.?|featuring|with)\s+|\s*\)\s*/i;

const clean = (s) => s.replace(/^[\s,;&()]+|[\s,;&()]+$/g, '').trim();

export function splitArtists(raw) {
  const full = String(raw || '').trim();
  if (!full) return [];
  const out = [];
  const seen = new Set();
  const add = (n) => {
    const v = clean(n);
    if (!v) return;
    const k = v.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(v); }
  };
  // protect known single artists by pulling them out first
  let rest = full;
  const lower = () => rest.toLowerCase();
  KEEP.forEach((name) => {
    let i = lower().indexOf(name);
    while (i >= 0) {
      add(rest.slice(i, i + name.length));
      rest = rest.slice(0, i) + ' ; ' + rest.slice(i + name.length);
      i = lower().indexOf(name);
    }
  });
  rest.split(SEP).forEach(add);
  return out.length ? out : [full];
}
