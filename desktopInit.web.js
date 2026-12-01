// Desktop only: network requests to the internet (lyrics lookup, update check) go through the Electron main process,
// which is not subject to the browser's cross-origin rules that would otherwise block them from this app's own origin.
(function () {
  const d = typeof window !== 'undefined' ? window.desktop : null;
  if (!d || !d.net || typeof window.fetch !== 'function') return;
  const original = window.fetch.bind(window);
  let seq = 0;
  const abortError = () => { try { return new DOMException('The operation was aborted.', 'AbortError'); } catch (e) { const x = new Error('Aborted'); x.name = 'AbortError'; return x; } };

  window.fetch = function (input, init) {
    const req = typeof Request !== 'undefined' && input instanceof Request ? input : null;
    // fetch(new Request(url, { method, headers, signal })) carries its settings on the Request; init overrides them
    const opts = { ...(req ? { method: req.method, headers: req.headers, signal: req.signal } : {}), ...(init || {}) };
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    if (!/^https?:\/\//i.test(url)) return original(input, init);
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const sig = opts.signal;
      const onAbort = () => { d.net.abort(id); reject(abortError()); };
      if (sig) { if (sig.aborted) { reject(abortError()); return; } sig.addEventListener('abort', onAbort, { once: true }); }
      const headers = {};
      if (opts.headers) new Headers(opts.headers).forEach((v, k) => { headers[k] = v; });
      d.net.fetch(id, url, { method: opts.method, headers, body: typeof opts.body === 'string' ? opts.body : undefined }).then((r) => {
        if (sig) sig.removeEventListener('abort', onAbort);
        const noBody = r.status === 101 || r.status === 204 || r.status === 205 || r.status === 304;
        const res = new Response(noBody ? null : r.body, { status: r.status, statusText: r.statusText, headers: r.headers });
        try { Object.defineProperty(res, 'url', { value: r.url }); } catch (e) { /* url stays empty */ }
        resolve(res);
      }, () => {
        if (sig) sig.removeEventListener('abort', onAbort);
        reject(new TypeError('Network request failed'));
      });
    });
  };
})();
