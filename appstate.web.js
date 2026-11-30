// Desktop AppState: "active" while the window is visible, "background" when it is minimised / hidden or about to close.
// The app saves its library, resume point, stats and backups whenever this leaves "active", so on close the window
// is held open for a moment (see desktop/main.js) after announcing "background".
const subs = new Set();
let closing = false;
const compute = () => (closing || (typeof document !== 'undefined' && document.visibilityState === 'hidden') ? 'background' : 'active');
let last = compute();
const update = () => {
  const now = compute();
  if (now === last) return;
  last = now;
  [...subs].forEach((fn) => { try { fn(now); } catch (e) { /* ignore */ } });
};

if (typeof document !== 'undefined') document.addEventListener('visibilitychange', update);
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { closing = true; update(); });
  // the page can come back from the browser's back/forward cache: it is no longer closing then
  window.addEventListener('pageshow', (e) => { if (e.persisted) { closing = false; update(); } });
  if (window.desktop && window.desktop.window) {
    window.desktop.window.onClosing(() => {
      closing = true;
      update();
      setTimeout(() => window.desktop.window.closingDone(), 1200); // time for the saves started above
    });
  }
}

export const AppState = {
  get currentState() { return compute(); },
  addEventListener(type, fn) {
    if (type !== 'change') return { remove() {} };
    subs.add(fn);
    return { remove: () => subs.delete(fn) };
  },
};
