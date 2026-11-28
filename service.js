import TrackPlayer, { Event, State } from 'react-native-track-player';
import { saveResume } from './resume';

// Runs in the background and handles the notification / lock screen / headset buttons.
module.exports = async function () {
  TrackPlayer.addEventListener(Event.RemotePlay, () => TrackPlayer.play());
  TrackPlayer.addEventListener(Event.RemotePause, () => TrackPlayer.pause());
  TrackPlayer.addEventListener(Event.RemoteStop, () => TrackPlayer.stop());
  TrackPlayer.addEventListener(Event.RemoteNext, () => TrackPlayer.skipToNext().catch(() => TrackPlayer.skip(0).catch(() => {})));
  TrackPlayer.addEventListener(Event.RemotePrevious, () => TrackPlayer.skipToPrevious().catch(() => {}));
  TrackPlayer.addEventListener(Event.RemoteSeek, (e) => { TrackPlayer.seekTo(e.position); saveResume(true); });
  // Keep the resume point fresh even when the app screen is closed.
  TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, () => saveResume());
  TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, () => saveResume(true));
  TrackPlayer.addEventListener(Event.PlaybackState, (e) => { if (e.state === State.Paused) saveResume(true); });
};
