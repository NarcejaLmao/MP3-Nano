import TrackPlayer, { Event, State } from 'react-native-track-player';
import { saveResume } from './resume';

// Runs in the background and handles the notification / lock screen / headset buttons.
module.exports = async function () {
  TrackPlayer.addEventListener(Event.RemotePlay, () => TrackPlayer.play());
  TrackPlayer.addEventListener(Event.RemotePause, () => TrackPlayer.pause());
  TrackPlayer.addEventListener(Event.RemoteStop, () => TrackPlayer.stop());
  TrackPlayer.addEventListener(Event.RemoteNext, () => TrackPlayer.skipToNext().catch(() => TrackPlayer.skip(0).then(() => TrackPlayer.play()).catch(() => {})));
  TrackPlayer.addEventListener(Event.RemotePrevious, async () => {
    // same behaviour as the in-app button: restart the song if it is well in, otherwise go back (wrapping to the last song)
    try {
      const p = await TrackPlayer.getProgress();
      if (p && p.position > 3) { await TrackPlayer.seekTo(0); saveResume(true); return; }
    } catch (e) { /* fall through to skipping */ }
    try { await TrackPlayer.skipToPrevious(); } catch (e) {
      try { const q = await TrackPlayer.getQueue(); if (q.length) { await TrackPlayer.skip(q.length - 1); await TrackPlayer.play(); } } catch (e2) {}
    }
  });
  TrackPlayer.addEventListener(Event.RemoteSeek, async (e) => {
    try { await TrackPlayer.seekTo(e.position); } catch (err) { /* ignore */ }
    saveResume(true); // save only after the seek landed, otherwise the old position is written
  });
  // Keep the resume point fresh even when the app screen is closed.
  TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, () => saveResume());
  TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, () => saveResume(true));
  TrackPlayer.addEventListener(Event.PlaybackState, (e) => { if (e.state === State.Paused) saveResume(true); });
};
