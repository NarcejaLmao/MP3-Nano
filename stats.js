import * as FileSystem from 'expo-file-system';
import TrackPlayer, { Event, State } from 'react-native-track-player';
import { writeAtomic, readJson } from './storage';
import { collapseTracks, identity } from './statsmerge';
import { splitArtists } from './artists';

// Listening stats: counts real time spent playing (paused / buffering time is not counted),
// per day and per song. Driven by player events, so it keeps counting with the screen off.
// Saved to its own file so it never touches the music library data.

const FILE = FileSystem.documentDirectory + 'stats.json';
const MAX_GAP = 15000; // never credit more than this between two ticks
const PLAY_MS = 30000; // a song counts as "played" after this much listening (or half of a short clip)

const fresh = () => ({ v: 1, since: Date.now(), totalMs: 0, plays: 0, days: {}, tracks: {} });
let data = fresh();
let loadP = null;
let started = false;
const subs = new Set();
let dirty = false;
let writing = false;
let lastSave = 0;

// live tracking state
let playing = false;
let lastTick = 0;
let cur = null;
let sess = { ms: 0, counted: false, dur: 0, lastPos: 0, id: null }; // id: the song this listening session belongs to

const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const fmtDur = (ms) => {
  const t = Math.floor((ms || 0) / 1000);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return h === 0 && m < 10 ? `${m}m ${sec}s` : `${m}m`;
  return `${sec}s`;
};

const notify = () => subs.forEach((f) => { try { f(); } catch (e) {} });
export const subscribe = (fn) => { subs.add(fn); return () => { subs.delete(fn); }; };

// Collapse entries of the same song (same title + artist) into one. Returns true if anything was merged.
const dedupe = (prefer) => {
  const r = collapseTracks(data.tracks, prefer);
  if (!r.merged) return false;
  data.tracks = r.tracks;
  return true;
};

export const load = () => loadP || (loadP = (async () => {
  try {
    const d = await readJson(FILE);
    if (d && typeof d === 'object') data = { ...fresh(), ...d, days: d.days || {}, tracks: d.tracks || {} };
  } catch (e) { /* first run: no file yet */ }
  if (dedupe()) { dirty = true; save(true); }
})());

let inflight = null; // the write in progress, so a forced save can wait for it instead of silently doing nothing
const save = async (force) => {
  if (writing) { // forced saves (leaving the app, restore) must really finish: wait for the running write, then write again if more changed
    if (force) { await inflight; return save(true); }
    return;
  }
  if (!dirty) return;
  const now = Date.now();
  if (!force && now - lastSave < 30000) return;
  writing = true; dirty = false; lastSave = now;
  inflight = (async () => {
    try { await writeAtomic(FILE, JSON.stringify(data)); } catch (e) { dirty = true; }
    writing = false;
  })();
  await inflight;
};

const toCur = (t) => (t ? { id: t.id, name: t.title || 'Unknown', artist: t.artist && t.artist !== 'Unknown artist' ? t.artist : '', album: t.album || '' } : null);
const newSess = (id = null) => { sess = { ms: 0, counted: false, dur: 0, lastPos: 0, id }; };

// Credit the time elapsed since the last tick to the total, today, and the current song.
const flush = (now = Date.now()) => {
  if (!playing) return;
  let d = now - lastTick;
  lastTick = now;
  if (d <= 0) return;
  if (d > MAX_GAP) d = MAX_GAP;
  const day = dayKey(new Date(now));
  data.totalMs += d;
  // A tick that straddles midnight is split, so listening just before 00:00 isn't credited to the new day.
  const dayStart = new Date(now).setHours(0, 0, 0, 0);
  const before = Math.min(d, Math.max(0, dayStart - (now - d)));
  if (before > 0) { const pk = dayKey(new Date(now - d)); data.days[pk] = (data.days[pk] || 0) + before; }
  if (d - before > 0) data.days[day] = (data.days[day] || 0) + (d - before);
  if (cur) {
    if (!data.tracks[cur.id]) {
      // the same song may already be listed under another file id (e.g. it was removed and added again): take that entry over
      const ident = identity(cur);
      const old = ident && Object.keys(data.tracks).find((k) => identity(data.tracks[k]) === ident);
      if (old) { data.tracks[cur.id] = data.tracks[old]; delete data.tracks[old]; }
    }
    const t = data.tracks[cur.id] || (data.tracks[cur.id] = { name: cur.name, artist: cur.artist, album: cur.album, ms: 0, plays: 0 });
    t.name = cur.name; t.artist = cur.artist; t.album = cur.album;
    t.ms = (t.ms || 0) + d; t.last = now;
    sess.ms += d;
    if (!sess.counted && sess.ms >= Math.min(PLAY_MS, sess.dur ? sess.dur * 0.5 : PLAY_MS)) {
      sess.counted = true; t.plays = (t.plays || 0) + 1; data.plays += 1;
    }
  }
  dirty = true;
  notify();
};

const refreshCur = async () => {
  try {
    const t = await TrackPlayer.getActiveTrack();
    if (t && !cur) { cur = toCur(t); newSess(cur.id); }
  } catch (e) {}
};

export const startTracking = () => {
  if (started) return;
  started = true;
  load();

  TrackPlayer.addEventListener(Event.PlaybackState, async (e) => {
    await load();
    const on = e.state === State.Playing;
    if (on && !playing) { playing = true; lastTick = Date.now(); if (!cur) refreshCur(); }
    else if (!on && playing) { flush(); playing = false; save(true); }
  });

  TrackPlayer.addEventListener(Event.PlaybackActiveTrackChanged, async (e) => {
    await load();
    flush();
    cur = toCur(e.track);
    // Only a different song starts a new listening session. The player also announces the song that is already
    // playing again when the queue is rebuilt around it (or briefly reports no track in between); that is still the
    // same listen, so it must not be counted as another play. A real restart is caught by the position check below.
    if (cur && cur.id !== sess.id) newSess(cur.id);
    if (dedupe(cur && cur.id)) dirty = true;
    save(true);
  });

  TrackPlayer.addEventListener(Event.PlaybackProgressUpdated, async (e) => {
    await load();
    if (!playing) return;
    flush();
    const p = e.position || 0;
    sess.dur = (e.duration || 0) * 1000;
    if (sess.lastPos - p > 5 && p < 3) newSess(sess.id); // song restarted (repeat one / seek to start)
    sess.lastPos = p;
    save();
  });

  TrackPlayer.addEventListener(Event.PlaybackQueueEnded, async () => {
    await load();
    if (playing) { flush(); playing = false; }
    newSess(); // the listen is over: playing the same song again later counts as a new play
    save(true);
  });

  // Already playing when this started (app reopened while music kept going)?
  (async () => {
    await load();
    try {
      const st = await TrackPlayer.getPlaybackState();
      cur = toCur(await TrackPlayer.getActiveTrack());
      if (st.state === State.Playing && !playing) { playing = true; lastTick = Date.now(); }
    } catch (e) { /* player not set up yet */ }
  })();
};

// Write everything to disk right now (used when the app leaves the screen, so the 30s throttle never loses time).
export const saveNow = async () => {
  await load();
  flush();
  await save(true);
};

export const resetStats = async () => {
  await load();
  data = fresh();
  newSess();
  dirty = true;
  notify();
  save(true);
};

// Backup / restore: a copy of all the numbers, and a way to replace them with a restored copy.
export const exportStats = async () => {
  await load();
  flush();
  return JSON.parse(JSON.stringify(data));
};

export const importStats = async (d) => {
  await load();
  if (!d || typeof d !== 'object') return; // a missing/invalid backup section must not throw, or wipe the stats already loaded
  data = { ...fresh(), ...d, days: d.days || {}, tracks: d.tracks || {} };
  dedupe(cur && cur.id);
  newSess();
  dirty = true;
  notify();
  await save(true);
};

const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

// Everything the stats screen shows, worked out from the saved data.
export const summarize = () => {
  const d = data;
  const now = new Date();
  const back = (n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
  const dayMs = (n) => d.days[dayKey(back(n))] || 0;
  const sum = (n) => { let t = 0; for (let i = 0; i < n; i++) t += dayMs(i); return t; };

  const last7 = [];
  for (let i = 6; i >= 0; i--) last7.push({ label: DAY_LETTERS[back(i).getDay()], ms: dayMs(i), today: i === 0 });

  let streak = 0;
  let i = dayMs(0) >= PLAY_MS ? 0 : 1; // not having listened yet today doesn't break the streak
  while (i < 3650 && dayMs(i) >= PLAY_MS) { streak++; i++; }

  const dayVals = Object.values(d.days);
  const activeDays = dayVals.filter((v) => v > 0).length;
  const bestDay = dayVals.reduce((a, b) => Math.max(a, b), 0);

  const trackList = Object.entries(d.tracks).map(([id, t]) => ({ id, ...t })).filter((t) => t.ms > 0);
  const allSongs = [...trackList].sort((a, b) => b.ms - a.ms);
  const topSongs = allSongs.slice(0, 5);

  const am = new Map();
  trackList.forEach((t) => {
    // a song with 2 artists counts toward each of them, not toward a merged artist
    splitArtists(t.artist).forEach((name) => {
      const k = name.toLowerCase();
      const a = am.get(k) || { name, ms: 0, plays: 0, songs: 0 };
      a.ms += t.ms; a.plays += t.plays || 0; a.songs += 1;
      am.set(k, a);
    });
  });
  const allArtists = [...am.values()].sort((a, b) => b.ms - a.ms);
  const topArtists = allArtists.slice(0, 5);

  return {
    since: d.since, totalMs: d.totalMs, plays: d.plays,
    today: dayMs(0), week: sum(7), month: sum(30),
    avgDay: activeDays ? d.totalMs / activeDays : 0,
    bestDay, streak, uniqueSongs: trackList.length,
    last7, topSongs, topArtists, allSongs, allArtists,
  };
};
