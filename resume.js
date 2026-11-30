import * as FileSystem from 'expo-file-system';
import TrackPlayer, { State } from 'react-native-track-player';
import { writeAtomic, readJson } from './storage';

// Remembers which song was playing and how far in, in its own small file so it can be written
// often (and from the background playback service) without touching the big library file.
export const RESUME = FileSystem.documentDirectory + 'resume.json';

let lastWrite = 0;
let lastId = null;
let lastPos = -1;
let suspended = false;
export const suspendResume = (v) => { suspended = v; };

// Reads the live player, so it never depends on React state that may be stale.
export async function saveResume(force) {
  const now = Date.now();
  if (suspended || (!force && now - lastWrite < 3000)) return;
  const prevWrite = lastWrite;
  lastWrite = now;
  try {
    const t = await TrackPlayer.getActiveTrack();
    if (!t) { lastWrite = prevWrite; return; } // nothing loaded: keep whatever was saved before, and don't let this empty check hold off the next real save
    const p = await TrackPlayer.getProgress();
    if (suspended) { lastWrite = prevWrite; return; }
    const pos = Math.round((p.position || 0) * 1000);
    if (t.id === lastId && Math.abs(pos - lastPos) < 500) { lastWrite = prevWrite; return; } // nothing moved (paused): skip the pointless write
    // atomic: this file is rewritten every few seconds, so the app being closed mid-write must never leave a torn file
    // (an unreadable resume file means the song restarts from the beginning)
    await writeAtomic(RESUME, JSON.stringify({ id: t.id, pos, dur: Math.round((p.duration || 0) * 1000), t: now }));
    lastId = t.id; lastPos = pos;
  } catch (e) { lastWrite = prevWrite; /* failed write: don't hold off the retry */ }
}

export async function readResume() {
  try { return await readJson(RESUME); } catch (e) { return null; }
}

// Puts the freshly loaded song `id` at `posMs` and makes sure it really got there.
// A seek is silently ignored while the player is still loading the file, and the player's state can still read
// "ready" from the song that was loaded first, so a single seek after a state check sometimes did nothing and the
// song started over from 0:00 (and that 0:00 then got saved as the resume point). So: wait until the right song is
// active and ready, seek, read the position back, and seek again if it didn't land. Resolves true once it did.
export async function restorePosition(id, posMs, tries = 40) {
  const want = posMs / 1000;
  for (let i = 0; i < tries; i++) {
    try {
      const act = await TrackPlayer.getActiveTrack();
      const st = (await TrackPlayer.getPlaybackState()).state;
      if (act && act.id === id && (st === State.Ready || st === State.Paused || st === State.Playing)) {
        await TrackPlayer.seekTo(want);
        await new Promise((r) => setTimeout(r, 150));
        const p = await TrackPlayer.getProgress();
        if (Math.abs((p.position || 0) - want) < 2) return true;
        continue; // ignored: try again
      }
    } catch (e) { /* player busy: try again */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}
