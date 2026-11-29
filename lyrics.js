// Embedded lyrics: reads the text out of an ID3 "USLT" (unsynchronised lyrics) frame.
//
// Frame layout: 1 byte text encoding, 3 bytes language, a "content descriptor" string ended by a
// terminator (one zero byte, or two for UTF-16), then the lyrics text in the same encoding.
//
// `frame` is the frame body as a binary string (one char per byte, as the tag reader works with it) and
// `decode(str, enc)` turns bytes in encoding `enc` into text. Returns '' when there is nothing usable.

export const MAX_LYRICS = 30000; // characters; a tag can't make the saved file or the screen unreasonably large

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
  return String(t || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_LYRICS);
}
