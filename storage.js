import * as FileSystem from 'expo-file-system';

// Crash-safe JSON storage.
//
// writeAtomic: writes to "<file>.tmp" first and then renames it over the real file, so the real file
// is always either the old complete version or the new complete version, never a half-written one
// (which is what a plain write leaves behind if the app is killed mid-write). Writes to the same file
// are queued one after another so two saves can never interleave.
//
// readJson: reads the real file, falls back to a complete leftover ".tmp", and if the file exists but
// is unreadable it is set aside as "<file>.corrupt" instead of being silently overwritten by an empty one.

const chains = new Map();

export function writeAtomic(path, text) {
  const prev = chains.get(path) || Promise.resolve();
  const run = prev.then(async () => {
    const tmp = path + '.tmp';
    await FileSystem.writeAsStringAsync(tmp, text);
    try {
      await FileSystem.moveAsync({ from: tmp, to: path });
    } catch (e) {
      await FileSystem.deleteAsync(path, { idempotent: true });
      await FileSystem.moveAsync({ from: tmp, to: path });
    }
  });
  chains.set(path, run.catch(() => {}));
  return run;
}

export async function readJson(path) {
  for (const p of [path, path + '.tmp']) {
    try {
      const v = JSON.parse(await FileSystem.readAsStringAsync(p));
      if (v && typeof v === 'object') return v;
    } catch (e) { /* missing or unreadable: try the next copy */ }
  }
  try {
    const info = await FileSystem.getInfoAsync(path);
    if (info.exists) {
      await FileSystem.deleteAsync(path + '.corrupt', { idempotent: true });
      await FileSystem.moveAsync({ from: path, to: path + '.corrupt' });
    }
  } catch (e) { /* best effort */ }
  return null;
}
