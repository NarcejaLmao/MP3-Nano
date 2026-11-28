import * as FileSystem from 'expo-file-system';
import TrackPlayer from 'react-native-track-player';

// Remembers which song was playing and how far in, in its own small file so it can be written
// often (and from the background playback service) without touching the big library file.
export const RESUME = FileSystem.documentDirectory + 'resume.json';

let lastWrite = 0;
let suspended = false;
export const suspendResume = (v) => { suspended = v; };

// Reads the live player, so it never depends on React state that may be stale.
export async function saveResume(force) {
  const now = Date.now();
  if (suspended || (!force && now - lastWrite < 2000)) return;
  lastWrite = now;
  try {
    const t = await TrackPlayer.getActiveTrack();
    if (!t) return; // nothing loaded: keep whatever was saved before
    const p = await TrackPlayer.getProgress();
    if (suspended) return;
    await FileSystem.writeAsStringAsync(RESUME, JSON.stringify({ id: t.id, pos: Math.round((p.position || 0) * 1000), dur: Math.round((p.duration || 0) * 1000), t: now }));
  } catch (e) { /* ignore */ }
}

export async function readResume() {
  try { return JSON.parse(await FileSystem.readAsStringAsync(RESUME)); } catch (e) { return null; }
}
