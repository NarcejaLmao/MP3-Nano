// Desktop stand-in for react-native-track-player (only used by the web/Electron build, see metro.config.js).
// It implements the part of the API this app uses on top of a single HTML audio element, and publishes the
// player to the desktop's media controls (MPRIS / media keys) through the Media Session API. The remote
// buttons come back in as the same Remote* events the Android notification sends, so service.js is shared.
import { useEffect, useRef, useState } from 'react';

export const State = { None: 'none', Ready: 'ready', Playing: 'playing', Paused: 'paused', Stopped: 'stopped', Buffering: 'buffering', Loading: 'loading', Error: 'error', Ended: 'ended' };
export const Event = {
  PlaybackState: 'playback-state',
  PlaybackActiveTrackChanged: 'playback-active-track-changed',
  PlaybackProgressUpdated: 'playback-progress-updated',
  PlaybackQueueEnded: 'playback-queue-ended',
  PlaybackError: 'playback-error',
  RemotePlay: 'remote-play',
  RemotePause: 'remote-pause',
  RemoteStop: 'remote-stop',
  RemoteNext: 'remote-next',
  RemotePrevious: 'remote-previous',
  RemoteSeek: 'remote-seek',
};
export const RepeatMode = { Off: 0, Track: 1, Queue: 2 };
export const Capability = { Play: 0, PlayFromId: 1, PlayFromSearch: 2, Pause: 3, Stop: 4, SeekTo: 5, Skip: 6, SkipToNext: 7, SkipToPrevious: 8, JumpForward: 9, JumpBackward: 10 };
export const AppKilledPlaybackBehavior = { ContinuePlayback: 'ContinuePlayback', PausePlayback: 'PausePlayback', StopPlaybackAndRemoveNotification: 'StopPlaybackAndRemoveNotification' };

/* ---------- events ---------- */
const listeners = new Map();
const emit = (ev, payload) => {
  const set = listeners.get(ev);
  if (!set) return;
  [...set].forEach((fn) => { try { const r = fn(payload || {}); if (r && r.catch) r.catch(() => {}); } catch (e) { /* a listener must never break playback */ } });
};
const addEventListener = (ev, fn) => {
  if (!listeners.has(ev)) listeners.set(ev, new Set());
  listeners.get(ev).add(fn);
  return { remove: () => listeners.get(ev).delete(fn) };
};

/* ---------- player state ---------- */
let audio = null;
let queue = [];
let index = -1;
let state = State.None;
let wantPlay = false;      // "play when ready" (RNTP's playWhenReady)
let repeat = RepeatMode.Off;
let rate = 1;
let pendingSeek = null;    // a seek asked for before the file has loaded; applied as soon as it has
let switching = false;     // a new file is loading, so the old one's pause event must be ignored
let progTimer = null;

const ms = typeof navigator !== 'undefined' && navigator.mediaSession ? navigator.mediaSession : null;
const dur = () => (audio && isFinite(audio.duration) ? audio.duration : 0);
const pos = () => (pendingSeek != null ? pendingSeek : (audio && audio.currentTime) || 0);

function sessionMeta() {
  if (!ms || typeof MediaMetadata === 'undefined') return;
  const t = queue[index];
  try {
    ms.metadata = t ? new MediaMetadata({ title: t.title || '', artist: t.artist || '', album: t.album || '', artwork: t.artwork ? [{ src: t.artwork, sizes: '512x512' }] : [] }) : null;
  } catch (e) { /* artwork refused: keep going without it */ }
}
function sessionPos() {
  if (!ms || !ms.setPositionState || !dur()) return;
  try { ms.setPositionState({ duration: dur(), playbackRate: rate, position: Math.min(pos(), dur()) }); } catch (e) { /* ignore */ }
}

function setState(s) {
  if (s === state) return;
  state = s;
  if (ms) { try { ms.playbackState = s === State.Playing ? 'playing' : (s === State.None || s === State.Stopped) ? 'none' : 'paused'; } catch (e) { /* ignore */ } }
  if (s === State.Playing && !progTimer) {
    progTimer = setInterval(() => {
      if (state !== State.Playing) return;
      emit(Event.PlaybackProgressUpdated, { position: pos(), duration: dur(), buffered: dur(), track: index });
      sessionPos();
    }, 1000);
  } else if (s !== State.Playing && progTimer) { clearInterval(progTimer); progTimer = null; }
  emit(Event.PlaybackState, { state: s });
}

function playNow() {
  if (!audio || !audio.getAttribute('src')) return Promise.resolve();
  return audio.play().catch((e) => {
    if (e && e.name === 'AbortError') return; // a newer load replaced this one
    wantPlay = false;
    setState(State.Error);
    emit(Event.PlaybackError, { code: 'playback-error', message: String((e && e.message) || e) });
  });
}

function load(i) {
  pendingSeek = null;
  const t = queue[i];
  if (!audio || !t) return;
  switching = true;
  audio.src = t.url;
  audio.loop = repeat === RepeatMode.Track;
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;
  setState(wantPlay ? State.Buffering : State.Loading);
  if (wantPlay) playNow();
}

function activate(i) {
  const lastIndex = index >= 0 ? index : undefined;
  const lastTrack = queue[index];
  const lastPosition = audio ? audio.currentTime || 0 : 0;
  index = i;
  load(i);
  sessionMeta();
  emit(Event.PlaybackActiveTrackChanged, { lastIndex, lastTrack, lastPosition, index: i, track: queue[i] });
}

function clearAll() {
  const lastIndex = index >= 0 ? index : undefined;
  const lastTrack = queue[index];
  const lastPosition = audio ? audio.currentTime || 0 : 0;
  wantPlay = false; pendingSeek = null; switching = false;
  queue = []; index = -1;
  if (audio) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
  setState(State.None);
  sessionMeta();
  if (lastIndex !== undefined) emit(Event.PlaybackActiveTrackChanged, { lastIndex, lastTrack, lastPosition, index: undefined, track: undefined });
}

function onEnded() {
  if (repeat === RepeatMode.Track) { audio.currentTime = 0; playNow(); return; }
  if (index < queue.length - 1) { activate(index + 1); return; }
  if (repeat === RepeatMode.Queue && queue.length) { activate(0); return; }
  wantPlay = false;
  setState(State.Ended);
  emit(Event.PlaybackQueueEnded, { track: index, position: pos() });
}

function setupAudio() {
  audio = new Audio();
  audio.preload = 'auto';
  audio.preservesPitch = true;
  const ready = () => {
    switching = false;
    if (pendingSeek != null) { try { audio.currentTime = pendingSeek; } catch (e) { /* ignore */ } pendingSeek = null; }
    if (!wantPlay && (state === State.Loading || state === State.Buffering)) setState(State.Ready);
    sessionPos();
  };
  audio.addEventListener('loadedmetadata', ready);
  audio.addEventListener('canplay', ready);
  audio.addEventListener('durationchange', sessionPos);
  audio.addEventListener('playing', () => { switching = false; setState(State.Playing); sessionPos(); });
  audio.addEventListener('waiting', () => { if (wantPlay && state === State.Playing) setState(State.Buffering); });
  audio.addEventListener('pause', () => {
    if (audio.ended || switching || index < 0) return;
    wantPlay = false;
    if (state === State.Playing || state === State.Buffering) setState(State.Paused);
    sessionPos();
  });
  audio.addEventListener('seeked', sessionPos);
  audio.addEventListener('ended', onEnded);
  audio.addEventListener('error', () => {
    if (!audio.getAttribute('src') || index < 0) return;
    wantPlay = false; switching = false;
    setState(State.Error);
    emit(Event.PlaybackError, { code: 'playback-source', message: (audio.error && audio.error.message) || 'The file could not be played' });
  });
  if (ms) {
    const on = (name, fn) => { try { ms.setActionHandler(name, fn); } catch (e) { /* not supported */ } };
    on('play', () => emit(Event.RemotePlay));
    on('pause', () => emit(Event.RemotePause));
    on('stop', () => emit(Event.RemoteStop));
    on('nexttrack', () => emit(Event.RemoteNext));
    on('previoustrack', () => emit(Event.RemotePrevious));
    on('seekto', (d) => emit(Event.RemoteSeek, { position: (d && d.seekTime) || 0 }));
  }
}

/* ---------- the API ---------- */
const TrackPlayer = {
  addEventListener,
  registerPlaybackService(factory) {
    // runs in the same page here (there is no separate background process on desktop)
    setTimeout(() => {
      try { Promise.resolve(factory()).then((fn) => (typeof fn === 'function' ? fn() : null)).catch(() => {}); } catch (e) { /* ignore */ }
    }, 0);
  },
  async setupPlayer() {
    if (audio) throw new Error('The player has already been initialized via setupPlayer.');
    setupAudio();
  },
  async updateOptions() { /* notification buttons are configured by the Media Session handlers instead */ },

  async add(tracks, insertBeforeIndex) {
    const list = (Array.isArray(tracks) ? tracks : [tracks]).map((t) => ({ ...t }));
    if (!list.length) return undefined;
    const at = insertBeforeIndex == null || insertBeforeIndex < 0 || insertBeforeIndex > queue.length ? queue.length : insertBeforeIndex;
    queue.splice(at, 0, ...list);
    if (index < 0) activate(0);
    else if (at <= index) index += list.length;
    return at;
  },
  async remove(which) {
    const idxs = [...new Set(Array.isArray(which) ? which : [which])].filter((n) => Number.isInteger(n) && n >= 0 && n < queue.length).sort((a, b) => b - a);
    for (const i of idxs) {
      const gone = queue[i];
      queue.splice(i, 1);
      if (i < index) index--;
      else if (i === index) {
        if (!queue.length) { queue = [gone]; clearAll(); return; }
        const lastPosition = audio ? audio.currentTime || 0 : 0;
        index = Math.min(i, queue.length - 1);
        load(index);
        sessionMeta();
        emit(Event.PlaybackActiveTrackChanged, { lastIndex: i, lastTrack: gone, lastPosition, index, track: queue[index] });
      }
    }
  },
  async removeUpcomingTracks() { if (index >= 0) queue.splice(index + 1); else queue = []; },
  async reset() { clearAll(); },
  async getQueue() { return queue.map((t) => ({ ...t })); },
  async getActiveTrack() { return queue[index] ? { ...queue[index] } : undefined; },
  async getActiveTrackIndex() { return index >= 0 ? index : undefined; },

  async skip(i) {
    if (!Number.isInteger(i) || i < 0 || i >= queue.length) throw new Error('The track index is out of bounds');
    if (i === index) { await TrackPlayer.seekTo(0); return; }
    activate(i);
  },
  async skipToNext() {
    if (index < queue.length - 1) activate(index + 1);
    else if (repeat === RepeatMode.Queue && queue.length) activate(0);
    else throw new Error('There is no tracks left to play');
  },
  async skipToPrevious() {
    if (index > 0) activate(index - 1);
    else if (repeat === RepeatMode.Queue && queue.length) activate(queue.length - 1);
    else throw new Error('There is no previous track');
  },

  async play() {
    if (index < 0 || !audio) return;
    wantPlay = true;
    if (state === State.Ended && audio.ended) { audio.currentTime = 0; } // a seek made after the end is kept
    if (state === State.Error) { load(index); return; }
    if (state !== State.Playing) setState(State.Buffering);
    await playNow();
  },
  async pause() {
    wantPlay = false;
    if (audio) audio.pause();
    if (state === State.Playing || state === State.Buffering) setState(State.Paused);
  },
  async stop() {
    wantPlay = false;
    pendingSeek = null; // a seek queued before the file loaded must not survive a stop, or the next play jumps to it instead of 0:00
    if (audio) { audio.pause(); if (audio.readyState >= 1) audio.currentTime = 0; }
    if (index >= 0) setState(State.Stopped);
  },
  async seekTo(sec) {
    if (!audio || index < 0) return;
    const s = Math.max(0, Number(sec) || 0);
    if (audio.readyState < 1) { pendingSeek = s; return; }
    audio.currentTime = s;
  },
  async setRepeatMode(m) { repeat = m; if (audio) audio.loop = m === RepeatMode.Track; },
  async setRate(r) { rate = Number(r) > 0 ? Number(r) : 1; if (audio) { audio.defaultPlaybackRate = rate; audio.playbackRate = rate; } sessionPos(); },
  async updateMetadataForTrack(i, meta = {}) {
    const t = queue[i];
    if (!t) return;
    ['title', 'artist', 'album', 'artwork'].forEach((k) => { if (meta[k] !== undefined) t[k] = meta[k]; });
    if (i === index) sessionMeta();
  },

  async getProgress() { return { position: pos(), duration: dur(), buffered: dur() }; },
  async getPlaybackState() { return { state }; },
};

export default TrackPlayer;
export const registerPlaybackService = TrackPlayer.registerPlaybackService;

/* ---------- hooks ---------- */
export function usePlaybackState() {
  const [s, setS] = useState({ state });
  useEffect(() => {
    setS({ state });
    const sub = addEventListener(Event.PlaybackState, (e) => setS({ state: e.state }));
    return () => sub.remove();
  }, []);
  return s;
}

export function useActiveTrack() {
  const [t, setT] = useState(queue[index]);
  useEffect(() => {
    setT(queue[index]);
    const sub = addEventListener(Event.PlaybackActiveTrackChanged, (e) => setT(e.track));
    return () => sub.remove();
  }, []);
  return t;
}

export function useTrackPlayerEvents(events, handler) {
  const ref = useRef(handler);
  ref.current = handler;
  const key = (events || []).join('|');
  useEffect(() => {
    const subs = (events || []).map((ev) => addEventListener(ev, (p) => ref.current({ ...p, type: ev })));
    return () => subs.forEach((x) => x.remove());
  }, [key]);
}
