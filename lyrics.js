// Embedded lyrics: reads the text out of an ID3 "USLT" (unsynchronised lyrics) frame.
//
// Frame layout: 1 byte text encoding, 3 bytes language, a "content descriptor" string ended by a
// terminator (one zero byte, or two for UTF-16), then the lyrics text in the same encoding.
//
// `frame` is the frame body as a binary string (one char per byte, as the tag reader works with it) and
// `decode(str, enc)` turns bytes in encoding `enc` into text. Returns '' when there is nothing usable.

export const MAX_LYRICS = 30000; // characters; a tag can't make the saved file or the screen unreasonably large

// Same clean-up for every source: unix line endings, no runs of blank lines, trimmed, capped.
const tidy = (t) => String(t || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_LYRICS);

export function parseUslt(frame, decode) {
  const f = String(frame || '');
  if (f.length < 5) return '';
  const enc = f.charCodeAt(0);
  let k = 4; // encoding byte + 3-byte language
  if (enc === 1 || enc === 2) {
    // UTF-16: the descriptor ends at a 2-byte zero, which sits on an even offset
    while (k + 1 < f.length && !(f.charCodeAt(k) === 0 && f.charCodeAt(k + 1) === 0)) k += 2;
    k += 2;
  } else {
    const z = f.indexOf('\0', k);
    k = z < 0 ? f.length : z + 1;
  }
  if (k >= f.length) return '';
  let t = '';
  try { t = decode(f.slice(k), enc); } catch (e) { return ''; }
  return tidy(t);
}

/* ---------- online lookup (LRCLIB: a free, public lyrics database, no account or key) ---------- */

const BASE = 'https://lrclib.net/api';
const CLIENT = 'MP3 Nano (https://github.com/NarcejaLmao/MP3-Nano)';
const HEADERS = { Accept: 'application/json', 'Lrclib-Client': CLIENT, 'User-Agent': CLIENT };

// "01 - Song (Official Video) [HD]" -> "Song". Versions that are really different songs ("Live", "Remix", "Acoustic" ...) are left alone,
// even when the bracket also holds a word that would normally be dropped, like "(Clean Bandit Remix)" or "(Official Remix)".
export const cleanTitle = (s) => String(s || '')
  .replace(/[\(\[](?![^)\]]*\b(?:remix|mix|live|acoustic|cover|karaoke|instrumental)\b)[^)\]]*\b(official|lyrics?|video|audio|visuali[sz]er|hd|hq|4k|remaster(?:ed)?|explicit|clean)\b[^)\]]*[\)\]]/gi, ' ')
  .replace(/[\(\[]\s*(?:feat|ft|featuring)\b[^)\]]*[\)\]]/gi, ' ')
  .replace(/\s+(?:feat\.|ft\.|featuring)\s+.+?(?=\s+[\(\[]|\s+-\s|$)/i, '') // "Song ft. X" without brackets: the lyrics database lists the plain title (needs the dot, so a title like "The Feat Song" is safe). Stops before a following "(Remix)" or " - Live", which names a different version
  .replace(/\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?\b.*$/i, '')
  .replace(/^\s*\d{1,3}\s*[-._)]\s+/, '')
  .replace(/\s+/g, ' ').trim();

// "A, B & C" / "A feat. B" -> "A"
// A comma followed by "The" is part of one name ("Tyler, The Creator"), not a second artist, so it is not split there.
export const primaryArtist = (s) => String(s || '').split(/\s*(?:,(?!\s*the\b)|;|&|\bfeat\.?\s|\bft\.?\s|\bfeaturing\b)\s*/i)[0].trim();

const norm = (s) => {
  let v = String(s || '').toLowerCase();
  try { v = v.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { /* no normalize: keep as is */ }
  // The catch-all range below also covers typographic punctuation (curly quotes, en/em dashes, ellipsis, CJK punctuation),
  // so "Don’t" would not equal "Don't" and the lyrics lookup missed any song whose tags use them. Drop those first
  // (also the multiplication / division signs and full-width punctuation such as "！" or "（", which the same range keeps).
  return v.replace(/[\u00d7\u00f7\u2000-\u206f\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/g, '').replace(/[^a-z0-9\u00c0-\uffff]+/g, '');
};

// The info tags a .lrc file can start with ([ar:Artist], [offset:+100] ...). Only these are dropped: this also runs on plain
// lyrics, where a section header like "[Chorus: Drake]" or "[Intro: Both]" is real text and must stay.
const LRC_INFO = /^\s*\[(?:ti|ar|al|au|lr|length|by|offset|re|tool|ve):[^\]]*\]\s*$/i;

// Synced (.lrc) lyrics -> plain text: drop [mm:ss.xx] stamps, <mm:ss.xx> word stamps and [ar:...] info lines.
export const stripTimestamps = (s) => String(s || '').split(/\r?\n/)
  .filter((l) => !LRC_INFO.test(l))
  .map((l) => l.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '').replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim())
  .join('\n');

// Synced (.lrc) text -> [{ t: ms, text }] sorted by time. Handles several stamps on one line ("[00:10.5][01:20.0]chorus"),
// the [offset:+/-ms] tag and word stamps (dropped). Lines without a stamp are ignored. Returns [] when there is no timing.
export function parseLrc(src) {
  const out = [];
  let offset = 0;
  const lines = String(src || '').split(/\r?\n/);
  // the offset applies to the whole file, wherever the tag sits (read it first, so lines above it are shifted too)
  for (const raw of lines) {
    const om = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw);
    if (om) { offset = parseInt(om[1], 10) || 0; break; }
  }
  for (const raw of lines) {
    if (/^\s*\[offset:/i.test(raw)) continue;
    const stamps = [];
    let rest = raw;
    let m;
    while ((m = /^\s*\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/.exec(rest))) {
      const frac = m[3] ? parseInt((m[3] + '00').slice(0, 3), 10) : 0;
      stamps.push(parseInt(m[1], 10) * 60000 + parseInt(m[2], 10) * 1000 + frac);
      rest = rest.slice(m[0].length);
    }
    if (!stamps.length) continue;
    const text = rest.replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '').trim();
    for (const t of stamps) out.push({ t: Math.max(0, t - offset), text });
  }
  return out.sort((a, b) => a.t - b.t);
}

// True when the text carries real timing (a few stamped lines), so it can be shown line by line.
export const isSynced = (s) => parseLrc(s).filter((l) => l.text).length >= 3;

// Index of the line being sung at `ms` (-1 before the first line). `lines` comes from parseLrc.
export function activeLine(lines, ms) {
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= ms) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

const textOf = (it) => tidy((it && it.plainLyrics) || stripTimestamps(it && it.syncedLyrics));
// What gets saved: the timed version when the database has one (the plain text is derived from it when shown), else plain.
const saveOf = (it) => { const sy = it && it.syncedLyrics; return sy && isSynced(sy) ? tidy(sy) : textOf(it); };

// Picks the result that really is this song, or null. A wrong song's lyrics are worse than none, so the title must
// match, the artist must match when known, and the length must be close when known.
// q: { name, artist, duration (seconds, 0 = unknown) }
export function bestMatch(items, q) {
  const nt = norm(cleanTitle(q.name)), na = norm(q.artist), ns = norm(primaryArtist(q.artist));
  let best = null, bestScore = -1;
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== 'object') continue;
    if (!it.instrumental && !textOf(it)) continue;
    const ti = norm(cleanTitle(it.trackName || it.name));
    if (!ti || !nt) continue;
    let score = 0;
    if (ti === nt) score += 4;
    else if ((ti.includes(nt) || nt.includes(ti)) && Math.min(ti.length, nt.length) / Math.max(ti.length, nt.length) >= 0.6) score += 2;
    else continue;
    if (na) {
      const ai = norm(it.artistName);
      if (!ai) continue;
      if (ai === na) score += 3;
      else if (ai.includes(na) || na.includes(ai) || (ns && (ai.includes(ns) || ns.includes(ai)))) score += 1;
      else continue;
    }
    if (q.duration > 0 && it.duration > 0) {
      const d = Math.abs(it.duration - q.duration);
      if (d > 10) continue;
      score += d <= 2 ? 3 : d <= 5 ? 1 : 0;
    }
    if (it.instrumental) score -= 1;
    if (it.syncedLyrics && isSynced(it.syncedLyrics)) score += 1; // prefer the timed version of the same song
    if (score > bestScore) { best = it; bestScore = score; }
  }
  return best;
}

// info: { name, artist, album?, duration? (ms) }. Resolves to one of
//   { status: 'found', text, source }   lyrics found
//   { status: 'instrumental' }          the database says the song has no lyrics
//   { status: 'none' }                  nothing matched (or not enough to go on: no title or artist)
//   { status: 'error' }                 couldn't reach the service (offline, timeout, rate limited): try again later
// opts.fetchFn / opts.timeoutMs exist for tests.
export async function findLyricsOnline(info, opts = {}) {
  const f = opts.fetchFn || fetch;
  const name = cleanTitle(info && info.name);
  const artist = String((info && info.artist) || '').trim();
  if (!name || !artist) return { status: 'none' }; // without an artist a common title would match the wrong song
  const album = String((info && info.album) || '').trim();
  const secs = info && info.duration > 0 ? Math.round(info.duration / 1000) : 0;
  const q = { name, artist, duration: secs };

  const call = async (path, params) => {
    const qs = Object.keys(params).filter((k) => params[k] !== '' && params[k] != null).map((k) => `${k}=${encodeURIComponent(params[k])}`).join('&');
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), opts.timeoutMs || 10000) : null;
    try {
      const r = await f(`${BASE}${path}?${qs}`, { headers: HEADERS, signal: ctl ? ctl.signal : undefined });
      if (r.status === 404) return { ok: true, data: null };
      if (!r.ok) return { ok: false };
      return { ok: true, data: await r.json() };
    } catch (e) { return { ok: false }; } finally { if (timer) clearTimeout(timer); }
  };
  const use = (it) => {
    if (!it) return null;
    if (it.instrumental) return { status: 'instrumental' };
    const text = textOf(it);
    return text ? { status: 'found', text: saveOf(it), source: 'LRCLIB' } : null;
  };

  // 1. exact lookup by title + artist (+ album and length when known)
  const exact = await call('/get', { track_name: name, artist_name: artist, album_name: album, duration: secs || '' });
  if (!exact.ok) return { status: 'error' };
  const hit = exact.data && use(bestMatch([exact.data], q));
  if (hit) return hit;

  // 2. looser search: title + first artist, then one free-text query
  // Try the full artist name first: "Earth, Wind & Fire" or "Simon & Garfunkel" are one artist, and cutting them down to
  // "Earth" / "Simon" finds nothing. The first-artist form follows for real collaborations ("A feat. B").
  const pa = primaryArtist(artist) || artist;
  const tries = [{ track_name: name, artist_name: artist }, { q: `${artist} ${name}` }];
  if (pa !== artist) tries.push({ track_name: name, artist_name: pa }, { q: `${pa} ${name}` });
  for (const params of tries) {
    const r = await call('/search', params);
    if (!r.ok) return { status: 'error' };
    const u = use(bestMatch(r.data, q));
    if (u) return u;
  }
  return { status: 'none' };
}
