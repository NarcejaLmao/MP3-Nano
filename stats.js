import * as FileSystem from 'expo-file-system';
import TrackPlayer, { Event, State } from 'react-native-track-player';
import { writeAtomic, readJson } from './storage';
import { collapseTracks, identity, seedYears } from './statsmerge';
import { splitArtists } from './artists';

// Listening stats: counts real time spent playing (paused / buffering time is not counted),
// per day and per song. Driven by player events, so it keeps counting with the screen off.
// Saved to its own file so it never touches the music library data.

const FILE = FileSystem.documentDirectory + 'stats.json';
const MAX_GAP = 15000; // never credit more than this between two ticks
const PLAY_MS = 30000; // a song counts as "played" after this much listening (or half of a short clip)

const fresh = () => ({ v: 1, since: Date.now(), totalMs: 0, plays: 0, days: {}, tracks: {}, years: {} });
const restored = (d) => ({ ...fresh(), ...d, days: d.days || {}, tracks: d.tracks || {}, years: seedYears(d) });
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
  let changed = false;
  [data, ...Object.values(data.years)].forEach((o) => {
    const r = collapseTracks(o.tracks, prefer);
    if (r.merged) { o.tracks = r.tracks; changed = true; }
  });
  return changed;
};

// The entry for the current song in one set of tracks (all-time, or one year's).
const entry = (tracks) => {
  if (!tracks[cur.id]) {
    // the same song may already be listed under another file id (e.g. it was removed and added again): take that entry over
    const ident = identity(cur);
    const old = ident && Object.keys(tracks).find((k) => identity(tracks[k]) === ident);
    if (old) { tracks[cur.id] = tracks[old]; delete tracks[old]; }
  }
  const t = tracks[cur.id] || (tracks[cur.id] = { name: cur.name, artist: cur.artist, album: cur.album, ms: 0, plays: 0 });
  t.name = cur.name; t.artist = cur.artist; t.album = cur.album;
  return t;
};
const yearOf = (y) => data.years[y] || (data.years[y] = { plays: 0, tracks: {} });

export const load = () => loadP || (loadP = (async () => {
  try {
    const d = await readJson(FILE);
    if (d && typeof d === 'object') { data = restored(d); if (!d.years) dirty = true; }
  } catch (e) { /* first run: no file yet */ }
  if (dedupe()) dirty = true;
  if (dirty) save(true);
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
    const add = (tracks, ms, at) => { if (ms > 0) { const e = entry(tracks); e.ms = (e.ms || 0) + ms; e.last = at; } };
    const t = entry(data.tracks);
    add(data.tracks, d, now);
    // same midnight split as above, so New Year's Eve listening stays in the old year
    if (before > 0) add(yearOf(new Date(now - d).getFullYear()).tracks, before, dayStart - 1);
    const year = yearOf(new Date(now).getFullYear());
    add(year.tracks, d - before, now);
    sess.ms += d;
    if (!sess.counted && sess.ms >= Math.min(PLAY_MS, sess.dur ? sess.dur * 0.5 : PLAY_MS)) {
      sess.counted = true; t.plays = (t.plays || 0) + 1; data.plays += 1;
      const yt = entry(year.tracks); yt.plays = (yt.plays || 0) + 1; year.plays += 1;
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
      if (cur && cur.id !== sess.id) newSess(cur.id); // so a later re-announcement of this song isn't a new listen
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
  const copy = JSON.parse(JSON.stringify(data));
  dropTestYear(copy);
  return copy;
};

export const importStats = async (d) => {
  await load();
  if (!d || typeof d !== 'object') return; // a missing/invalid backup section must not throw, or wipe the stats already loaded
  data = restored(d);
  dedupe(cur && cur.id);
  newSess();
  dirty = true;
  notify();
  await save(true);
};

const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

// Songs, artists and albums of one set of tracks, most listened first.
const rank = (tracks) => {
  const songs = Object.entries(tracks).map(([id, t]) => ({ id, ...t })).filter((t) => t.ms > 0).sort((a, b) => b.ms - a.ms);
  const am = new Map(), bm = new Map();
  const add = (map, key, name, t) => {
    const a = map.get(key) || { name, ms: 0, plays: 0, songs: 0 };
    a.ms += t.ms; a.plays += t.plays || 0; a.songs += 1;
    map.set(key, a);
    return a;
  };
  songs.forEach((t) => {
    // a song with 2 artists counts toward each of them, not toward a merged artist
    const names = splitArtists(t.artist);
    names.forEach((name) => add(am, name.toLowerCase(), name, t));
    const album = (t.album || '').trim();
    if (album && album.toLowerCase() !== 'unknown album') add(bm, `${album}|${names[0] || ''}`.toLowerCase(), album, t).artist = names[0] || '';
  });
  const byMs = (m) => [...m.values()].sort((a, b) => b.ms - a.ms);
  return { songs, artists: byMs(am), albums: byMs(bm) };
};

// Developer settings: a made-up year for trying out the year screen and Wrapped. It only adds days and songs under
// TEST_YEAR, so real totals are untouched, and it is left out of backups.
export const TEST_YEAR = 1999;
const isTestDay = (k) => k.startsWith(`${TEST_YEAR}-`);
const dropTestYear = (d) => {
  delete d.years[TEST_YEAR];
  Object.keys(d.days).filter(isTestDay).forEach((k) => delete d.days[k]);
};
export const setTestYear = async (on) => {
  await load();
  dropTestYear(data);
  if (on) {
    const tracks = {};
    let plays = 0;
    for (let i = 1; i <= 12; i++) {
      const n = 41 - i * 3;
      tracks[`test_${i}`] = { name: `Test song ${i}`, artist: `Test artist ${(i % 6) + 1}`, album: `Test album ${(i % 4) + 1}`, ms: n * 180000, plays: n };
      plays += n;
    }
    for (let i = 0; i < 60; i++) data.days[dayKey(new Date(TEST_YEAR, i % 12, 1 + Math.floor(i / 12)))] = 600000 + i * 30000;
    data.years[TEST_YEAR] = { plays, tracks };
  }
  dirty = true;
  notify();
  await save(true);
};

// Years that have any listening, newest first.
export const statsYears = () => [...new Set([...Object.keys(data.days).map((k) => k.slice(0, 4)), ...Object.keys(data.years)])].map(Number).sort((a, b) => b - a);

// One calendar year: what the stats screen shows, and the data for MP3 Nano Wrapped.
// Call load() first. Times are in milliseconds. topSong / topArtist / topAlbum / bestDay / topMonth are null when there is nothing.
export const summarizeYear = (year) => {
  const y = data.years[year] || { plays: 0, tracks: {} };
  const { songs, artists, albums } = rank(y.tracks);
  const days = Object.entries(data.days).filter(([k, v]) => k.startsWith(`${year}-`) && v > 0).sort(([a], [b]) => (a < b ? -1 : 1));
  const months = new Array(12).fill(0);
  let totalMs = 0, bestDay = null, longestStreak = 0, run = 0, prev = null;
  days.forEach(([k, ms]) => {
    totalMs += ms;
    months[Number(k.slice(5, 7)) - 1] += ms;
    if (!bestDay || ms > bestDay.ms) bestDay = { day: k, ms };
    if (ms < PLAY_MS) return;
    const n = Date.UTC(year, Number(k.slice(5, 7)) - 1, Number(k.slice(8))) / 86400000;
    run = prev === n - 1 ? run + 1 : 1;
    prev = n;
    longestStreak = Math.max(longestStreak, run);
  });
  const m = months.indexOf(Math.max(...months));
  return {
    year, totalMs, plays: y.plays, songs, // songs: all of them, for finding artwork
    topSong: songs[0] || null, topSongs: songs.slice(0, 5),
    topArtist: artists[0] || null, topArtists: artists.slice(0, 5),
    topAlbum: albums[0] || null, topAlbums: albums.slice(0, 5),
    uniqueSongs: songs.length, uniqueArtists: artists.length,
    activeDays: days.length, longestStreak, bestDay,
    months, topMonth: totalMs ? { month: m, ms: months[m] } : null, // month: 0 = January
  };
};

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

  const dayVals = Object.entries(d.days).filter(([k]) => !isTestDay(k)).map(([, v]) => v);
  const activeDays = dayVals.filter((v) => v > 0).length;
  const bestDay = dayVals.reduce((a, b) => Math.max(a, b), 0);

  const { songs: allSongs, artists: allArtists } = rank(d.tracks);
  const topSongs = allSongs.slice(0, 5);
  const topArtists = allArtists.slice(0, 5);

  return {
    since: d.since, totalMs: d.totalMs, plays: d.plays,
    today: dayMs(0), week: sum(7), month: sum(30),
    avgDay: activeDays ? d.totalMs / activeDays : 0,
    bestDay, streak, uniqueSongs: allSongs.length, years: statsYears(),
    last7, topSongs, topArtists, allSongs, allArtists,
  };
};
