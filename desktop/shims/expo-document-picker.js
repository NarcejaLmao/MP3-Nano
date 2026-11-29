// Desktop stand-in for expo-document-picker: the native file dialog, returning real file paths.
const d = typeof window !== 'undefined' ? window.desktop : null;

export async function getDocumentAsync(o = {}) {
  if (!d) throw new Error('The desktop bridge is not available (run MP3 Nano through Electron)');
  const type = Array.isArray(o.type) ? o.type.join(',') : String(o.type || '*/*');
  const assets = await d.dialog.pickFiles({ multiple: !!o.multiple, audio: /audio/i.test(type), copyToCache: o.copyToCacheDirectory !== false });
  return assets && assets.length ? { canceled: false, assets } : { canceled: true, assets: null };
}

export default { getDocumentAsync };
