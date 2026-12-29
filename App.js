import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, FlatList, StyleSheet, SafeAreaView, Platform, Animated, Easing, PanResponder, TextInput, ScrollView, Image, Modal, Pressable, Vibration, Linking, Switch, useWindowDimensions, PermissionsAndroid, StatusBar as RNStatusBar } from 'react-native';
import * as FileSystem from 'expo-file-system';
import { Alert } from './alert'; // native alert on Android, native dialog on desktop
import { AppState } from './appstate'; // React Native's on Android, window visibility on desktop
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import { saveResume, readResume, suspendResume, restorePosition, RESUME } from './resume';
import { checkForUpdate, downloadAndInstall, CURRENT, RELEASES_URL, REPO } from './updater';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import TrackPlayer, { Capability, AppKilledPlaybackBehavior, RepeatMode, State, Event, useActiveTrack, usePlaybackState, useTrackPlayerEvents } from 'react-native-track-player';
import * as DocumentPicker from 'expo-document-picker';
import { load as loadStats, summarize, summarizeYear, statsYears, setTestYear, TEST_YEAR, resetStats, fmtDur, exportStats, importStats, saveNow as saveStatsNow } from './stats';
import { writeAtomic, readJson } from './storage';
import Wrapped, { seasonYear, wrappedReady, wrappedDue, markWrappedSeen } from './wrapped';
import { splitArtists } from './artists';
import { applyOrder, sortSongs, sortGroups, addedAt, sortLabel, SORTS } from './order';
import { dedupeTracks, makeKey, makeSeen } from './dedupe';
import { parseUslt, findLyricsOnline, parseLrc, isSynced, activeLine, stripTimestamps } from './lyrics';
import { buildBackup, parseBackup, applyBackup, describeBackup, pendingCount } from './backup';
import { runAuto, setFolder as setBackupFolder, clearFolder as clearBackupFolder, snapshotBeforeRestore, listSnapshots, readSnapshot, getStatus as backupStatus, stamp as backupStamp, whenLabel } from './autobackup';

const PAL = [['#ff6a88', '#ff99ac'], ['#5ee7df', '#b490ca'], ['#f6d365', '#fda085'], ['#667eea', '#764ba2'], ['#43e97b', '#38f9d7'], ['#fa709a', '#fee140']];
const pal = (name = '') => PAL[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % PAL.length];
const fmt = (ms) => { const s = Math.max(0, Math.floor((ms || 0) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// lazily-created Animated.Value (useRef(new Animated.Value()) allocates a throwaway value on every render)
const useVal = (init) => { const r = useRef(null); if (r.current === null) r.current = new Animated.Value(init); return r.current; };

/* ---------- glass surface ---------- */
const USE_BLUR = true; // real blur is optional; the background is already soft
const Glass = ({ style, children, intensity = 45, round }) => (
  <View style={[g.glass, round && { borderRadius: 999 }, style]}>
    {USE_BLUR && <BlurView intensity={intensity} tint="dark" experimentalBlurMethod="dimezisBlurView" style={StyleSheet.absoluteFill} />}
    <View style={[StyleSheet.absoluteFill, { backgroundColor: USE_BLUR ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.12)' }]} />
    <LinearGradient pointerEvents="none" colors={['rgba(255,255,255,0.28)', 'rgba(255,255,255,0)']} style={[StyleSheet.absoluteFill, { height: '55%' }]} />
    {children}
  </View>
);


/* ---------- sleek motion helpers ---------- */
const APressable = Animated.createAnimatedComponent(Pressable);
// drop-in TouchableOpacity replacement: springy press-down scale + soft dim
const Tap = ({ style, children, scaleTo = 0.93, activeOpacity, nudge = 0, rotate = 0, haptic = false, ...rest }) => {
  const v = useVal(0);
  const nRef = useRef(null), rRef = useRef(null);
  if (nudge && !nRef.current) nRef.current = new Animated.Value(0);
  if (rotate && !rRef.current) rRef.current = new Animated.Value(0);
  const n = nRef.current, r = rRef.current;
  const to = (x) => Animated.spring(v, { toValue: x, useNativeDriver: true, speed: 40, bounciness: x ? 0 : 10 }).start();
  const fire = (e) => {
    if (haptic) Vibration.vibrate(8);
    if (nudge) { n.setValue(0); Animated.sequence([Animated.timing(n, { toValue: 1, duration: 90, useNativeDriver: true }), Animated.spring(n, { toValue: 0, friction: 3, tension: 160, useNativeDriver: true })]).start(); }
    if (rotate) { r.setValue(0); Animated.timing(r, { toValue: 1, duration: 480, easing: Easing.out(Easing.back(1.5)), useNativeDriver: true }).start(); }
    rest.onPress && rest.onPress(e);
  };
  const tf = [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, scaleTo] }) }];
  if (nudge) tf.push({ translateX: n.interpolate({ inputRange: [0, 1], outputRange: [0, nudge] }) });
  if (rotate) tf.push({ rotate: r.interpolate({ inputRange: [0, 1], outputRange: ['0deg', rotate + 'deg'] }) });
  return (
    <APressable {...rest} onPress={fire} onPressIn={(e) => { to(1); rest.onPressIn && rest.onPressIn(e); }} onPressOut={(e) => { to(0); rest.onPressOut && rest.onPressOut(e); }}
      style={[style, { opacity: v.interpolate({ inputRange: [0, 1], outputRange: [1, 0.78] }), transform: tf }]}>
      {children}
    </APressable>
  );
};
// text/blocks that slide + fade in whenever `k` changes (track titles, status line)
const Swap = ({ k, style, children }) => {
  const v = useVal(1);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    v.setValue(0);
    Animated.timing(v, { toValue: 1, duration: 420, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [k]);
  return <Animated.View style={[style, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }]}>{children}</Animated.View>;
};
// springy pop whenever `k` changes (hearts, play/pause icon)
const Pop = ({ k, from = 0.55, style, children }) => {
  const v = useVal(1);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    v.setValue(from);
    Animated.spring(v, { toValue: 1, friction: 4, tension: 150, useNativeDriver: true }).start();
  }, [k]);
  return <Animated.View style={[style, { transform: [{ scale: v }] }]}>{children}</Animated.View>;
};
// list rows glide + fade in, staggered (only the first screenful so scrolling stays calm)
const Enter = ({ i = 0, children }) => {
  const early = useRef(i < 12).current; // decided once per row, so the row never remounts
  const v = useRef(null);
  if (early && !v.current) v.current = new Animated.Value(0);
  useEffect(() => {
    if (early) Animated.timing(v.current, { toValue: 1, duration: 480, delay: i * 55, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, []);
  if (!early) return children;
  const a = v.current;
  return <Animated.View style={{ opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [22, 0] }) }, { scale: a.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) }] }}>{children}</Animated.View>;
};
// soft expanding ring behind the play button while music plays
const PulseRing = ({ active, color }) => {
  const burst = useVal(0);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    burst.setValue(0);
    Animated.timing(burst, { toValue: 1, duration: 650, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [active]);
  return <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: 999, borderColor: color, borderWidth: 4,
    opacity: burst.interpolate({ inputRange: [0, 1], outputRange: [0.8, 0] }), transform: [{ scale: burst.interpolate({ inputRange: [0, 1], outputRange: [1, 2.2] }) }] }} />;
};
// one-shot ring on play/pause taps only (no continuous looping)
// title letters rise in one after another
const AnimTitle = ({ text, style }) => {
  const letters = [...text];
  const vals = useRef(letters.map(() => new Animated.Value(0))).current;
  useEffect(() => {
    Animated.stagger(55, vals.map((v) => Animated.spring(v, { toValue: 1, friction: 7, tension: 90, useNativeDriver: true }))).start();
  }, []);
  return (
    <View style={{ flexDirection: 'row' }}>
      {letters.map((ch, n) => ch === ' '
        ? <View key={n} style={{ width: (style.fontSize || 34) * 0.28 }} />
        : <Animated.Text key={n} style={[style, { opacity: vals[n], transform: [{ translateY: vals[n].interpolate({ inputRange: [0, 1], outputRange: [18, 0] }) }, { scale: vals[n].interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) }] }]}>{ch}</Animated.Text>)}
    </View>
  );
};

/* ---------- icons drawn with views ---------- */
const Tri = ({ dir, s, c }) => (
  <View style={{ width: 0, height: 0, borderTopWidth: s * 0.62, borderBottomWidth: s * 0.62, borderTopColor: 'transparent', borderBottomColor: 'transparent',
    ...(dir === 'r' ? { borderLeftWidth: s, borderLeftColor: c } : { borderRightWidth: s, borderRightColor: c }) }} />
);
const PlayIcon = ({ c, s = 22 }) => <View style={{ marginLeft: s * 0.2 }}><Tri dir="r" s={s} c={c} /></View>;
const PauseIcon = ({ c, s = 22 }) => (
  <View style={{ flexDirection: 'row' }}>
    <View style={{ width: s * 0.3, height: s * 1.2, borderRadius: 3, backgroundColor: c, marginRight: s * 0.28 }} />
    <View style={{ width: s * 0.3, height: s * 1.2, borderRadius: 3, backgroundColor: c }} />
  </View>
);
const SkipIcon = ({ dir, c, s = 15 }) => (
  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
    {dir === 'l' && <View style={{ width: 3, height: s * 1.24, borderRadius: 2, backgroundColor: c, marginRight: 2 }} />}
    <Tri dir={dir} s={s} c={c} />
    {dir === 'r' && <View style={{ width: 3, height: s * 1.24, borderRadius: 2, backgroundColor: c, marginLeft: 2 }} />}
  </View>
);
const PlusIcon = () => (
  <View style={{ width: 16, height: 16, alignItems: 'center', justifyContent: 'center' }}>
    <View style={{ position: 'absolute', width: 16, height: 2.5, borderRadius: 2, backgroundColor: '#fff' }} />
    <View style={{ position: 'absolute', width: 2.5, height: 16, borderRadius: 2, backgroundColor: '#fff' }} />
  </View>
);

/* ---------- ID3 tags: title, artist, album, cover ---------- */
const B64 = FileSystem.EncodingType.Base64;
const num = (b, o, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b.charCodeAt(o + i); return v; };
const synch = (b, o) => ((b.charCodeAt(o) & 127) << 21) | ((b.charCodeAt(o + 1) & 127) << 14) | ((b.charCodeAt(o + 2) & 127) << 7) | (b.charCodeAt(o + 3) & 127);
const u16 = (str, be) => {
  let i = 0, out = '';
  if (str.charCodeAt(0) === 0xff && str.charCodeAt(1) === 0xfe) { be = false; i = 2; } else if (str.charCodeAt(0) === 0xfe && str.charCodeAt(1) === 0xff) { be = true; i = 2; }
  for (; i + 1 < str.length; i += 2) { const a = str.charCodeAt(i), c = str.charCodeAt(i + 1); out += String.fromCharCode(be ? a * 256 + c : c * 256 + a); }
  return out;
};
const txt = (str, enc) => {
  let v = str;
  if (enc === 1) v = u16(str, false); else if (enc === 2) v = u16(str, true);
  else if (enc === 3) { try { v = decodeURIComponent(escape(str)); } catch (e) {} }
  return v.replace(/\0+$/, '').replace(/\0+/g, ', ').trim();
};
const readMeta = async (uri, id, opts = {}) => {
  const out = {};
  let lyr = '';
  const readAt = async (pos, len) => atob(await FileSystem.readAsStringAsync(uri, { encoding: B64, position: pos, length: len }));
  // one frame: `f` is its body as a binary string
  const handle = async (fid, f) => {
    if (fid === 'TIT2') out.title = txt(f.slice(1), f.charCodeAt(0));
    else if (fid === 'TPE1') out.artist = txt(f.slice(1), f.charCodeAt(0));
    else if (fid === 'TALB') out.album = txt(f.slice(1), f.charCodeAt(0));
    else if (fid === 'TYER' || fid === 'TDRC' || fid === 'TDRL' || fid === 'TDOR') { const y = Number((txt(f.slice(1), f.charCodeAt(0)).match(/\d{4}/) || [])[0]); if (y && (!out.year || fid === 'TDOR')) out.year = y; } // TDOR = original release
    else if (fid === 'USLT' && !lyr && !opts.noLyrics) lyr = parseUslt(f, txt);
    else if (fid === 'APIC' && !out.cover && !opts.noCover) {
      const enc = f.charCodeAt(0);
      const i = f.indexOf('\0', 1);
      if (i < 0) return; // no end to the MIME string: a damaged frame, there is no usable picture in it
      const mime = f.slice(1, i);
      let k = i + 2;
      if (enc === 1 || enc === 2) { while (k + 1 < f.length && !(f.charCodeAt(k) === 0 && f.charCodeAt(k + 1) === 0)) k += 2; k += 2; }
      else { const z = f.indexOf('\0', k); if (z < 0) return; k = z + 1; } // no end to the description: nothing after it can be trusted as image data
      const img = f.slice(k);
      if (img.length > 200) {
        const cu = `${DIR}${id}.${/png/i.test(mime) ? 'png' : 'jpg'}`;
        await FileSystem.writeAsStringAsync(cu, btoa(img), { encoding: B64 });
        out.cover = cu;
      }
    }
  };
  const WANT = { TYER: 1, TDRC: 1, TDRL: 1, TDOR: 1, TIT2: 1, TPE1: 1, TALB: 1, USLT: 1, APIC: 1 };
  try {
    if (typeof atob !== 'function') return out;
    // read the 10-byte header first, then only as much as the tag actually is (usually a few KB, not 3 MB)
    const head = await readAt(0, 10);
    if (head.slice(0, 3) !== 'ID3') return out;
    const tagEnd = synch(head, 6) + 10;
    const ver = head.charCodeAt(3);
    if (tagEnd <= 3145728) {
      const b = await readAt(0, tagEnd);
      const end = Math.min(synch(b, 6) + 10, b.length);
      let p = 10;
      if (b.charCodeAt(5) & 0x40) p += ver === 4 ? synch(b, 10) : num(b, 10, 4) + 4;
      while (p + 10 <= end) {
        const fid = b.substr(p, 4);
        if (!/^[A-Z0-9]{4}$/.test(fid)) break;
        const size = ver === 4 ? synch(b, p + 4) : num(b, p + 4, 4);
        const st0 = p + 10;
        if (size < 0 || st0 + size > b.length) break;
        if (size > 0) await handle(fid, b.substr(st0, size)); // an empty frame is skipped, it must not end the scan and drop the frames after it
        p = st0 + size;
      }
    } else {
      // A huge tag (a very large embedded cover): loading it whole is too much, and cutting it off lost every frame after
      // the cover (often the lyrics). Walk the frames by their headers and read only the bodies that are wanted.
      let p = 10;
      if (head.charCodeAt(5) & 0x40) { const eh = await readAt(10, 4); p += ver === 4 ? synch(eh, 0) : num(eh, 0, 4) + 4; }
      while (p + 10 <= tagEnd) {
        const h = await readAt(p, 10);
        const fid = h.slice(0, 4);
        if (!/^[A-Z0-9]{4}$/.test(fid)) break;
        const size = ver === 4 ? synch(h, 4) : num(h, 4, 4);
        if (size < 0 || p + 10 + size > tagEnd) break;
        // text and lyrics frames are small; a cover is taken only if it is a sane size and still wanted
        if (size > 0 && WANT[fid] && (fid !== 'APIC' ? size <= 1048576 : (!out.cover && !opts.noCover && size <= 6291456))) await handle(fid, await readAt(p + 10, size));
        p += 10 + size;
      }
    }
    if (lyr) { const lu = `${DIR}${id}.lyr`; await FileSystem.writeAsStringAsync(lu, lyr); out.lyrics = lu; }
  } catch (e) {}
  return out;
};

/* ---------- living background ---------- */
const Glow = ({ color, size, style }) => (
  <View pointerEvents="none" style={[{ position: 'absolute', width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]}>
    {[1, 0.86, 0.72, 0.58, 0.45, 0.33, 0.22, 0.12].map((f) => (
      <View key={f} style={{ position: 'absolute', width: size * f, height: size * f, borderRadius: size, backgroundColor: color, opacity: 0.1 }} />
    ))}
  </View>
);
const Drift = ({ dx, dy, ms, paused, children }) => {
  const v = useVal(0);
  useEffect(() => {
    if (paused) return; // frozen in place (keeps its position) while the stats sheet's blur is on screen
    const e = Easing.inOut(Easing.sin);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: ms, easing: e, useNativeDriver: true }),
      Animated.timing(v, { toValue: 0, duration: ms, easing: e, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [paused]);
  return (
    <Animated.View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [0, dx] }) }, { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, dy] }) }] }]}>{children}</Animated.View>
    </Animated.View>
  );
};
const BgLayer = ({ colors, op, paused }) => (
  <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: op }]}>
    <Drift paused={paused} dx={70} dy={60} ms={9000}><Glow color={colors[0]} size={460} style={{ top: -150, left: -150 }} /></Drift>
    <Drift paused={paused} dx={-60} dy={80} ms={11500}><Glow color={colors[1]} size={500} style={{ top: 230, right: -230 }} /></Drift>
    <Drift paused={paused} dx={80} dy={-50} ms={13500}><Glow color={colors[0]} size={420} style={{ bottom: -150, left: -110 }} /></Drift>
  </Animated.View>
);
const Eq = () => {
  const vals = useRef([0, 1, 2].map(() => new Animated.Value(0.35))).current;
  useEffect(() => {
    vals.forEach((v, i) => Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 380 + i * 130, useNativeDriver: true }),
      Animated.timing(v, { toValue: 0.3, duration: 380 + i * 130, useNativeDriver: true }),
    ])).start());
    return () => vals.forEach((v) => v.stopAnimation());
  }, []);
  return <View style={s.eq}>{vals.map((v, i) => <Animated.View key={i} style={[s.eqBar, { transform: [{ translateY: v.interpolate({ inputRange: [0.3, 1], outputRange: [5.6, 0] }) }, { scaleY: v }] }]} />)}</View>;
};

const DIR = FileSystem.documentDirectory + 'music/';
const STORE = FileSystem.documentDirectory + 'library.json';
const PENDING = FileSystem.documentDirectory + 'pending-restore.json';
const PENDING_MAX_AGE = 60 * 24 * 3600 * 1000;
const FOLDER_NOTE = Platform.OS === 'web' ? '' : "\n\nAndroid doesn't let apps use the top-level Downloads folder, so choose another one, such as Documents or a new folder.";
const RATES = [0.75, 1, 1.25, 1.5, 2];
const SLEEPS = [0, 15, 30, 60];
const LYR_RETRY = 30 * 24 * 3600 * 1000; // a song with no lyrics online is looked up again after this long
/* ---------- playback progress (isolated so the 1-per-second ticks only re-render these tiny components) ---------- */
const PROG_EVENTS = [Event.PlaybackActiveTrackChanged, Event.PlaybackState];
let progVal = { position: 0, duration: 0 };
const progSubs = new Set();
let progBusy = null, progPollers = 0, progTimer = null;
let progSeq = 0, progApplied = 0; // each read gets a number; a slower, older read must never overwrite a newer one
// force = true skips the "already asking" shortcut (used right after a seek, which must read fresh values)
const progRefresh = (force) => {
  if (progBusy && !force) return progBusy;
  const my = ++progSeq;
  const run = (async () => {
    try {
      const x = await TrackPlayer.getProgress();
      if (my < progApplied) return; // a newer read (e.g. right after a seek) already landed: this one is stale
      progApplied = my;
      if (x.position !== progVal.position || x.duration !== progVal.duration) {
        progVal = { position: x.position, duration: x.duration };
        progSubs.forEach((f) => f(progVal));
      }
    } catch (e) {}
  })();
  progBusy = run;
  run.then(() => { if (progBusy === run) progBusy = null; });
  return run;
};
const progForce = () => progRefresh(true);
const progOnEvent = () => { progRefresh(); };
const useProg = (playing) => {
  const [p, setP] = useState(progVal);
  useEffect(() => { progSubs.add(setP); setP(progVal); return () => { progSubs.delete(setP); }; }, []);
  useTrackPlayerEvents(PROG_EVENTS, progOnEvent);
  useEffect(() => {
    progRefresh();
    if (!playing) return; // nothing to poll while paused
    if (++progPollers === 1) progTimer = setInterval(() => { if (AppState.currentState === 'active') progRefresh(); }, 1000);
    return () => { if (--progPollers === 0) { clearInterval(progTimer); progTimer = null; } };
  }, [playing]);
  return [p, progForce];
};

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const SeekBar = React.memo(({ art, accent, playing, rate, onDur }) => {
  const [p, refresh] = useProg(playing);
  const [drag, setDrag] = useState(null);
  const [bw, setBw] = useState(0);
  const f = useVal(0);      // 0..1 position, driven natively so it glides between the 1s ticks
  const knobS = useVal(1);
  const live = useRef({ dur: 0, w: 1, x0: 0, lastPos: 0 });
  const dur = p.duration * 1000;
  const pos = p.position * 1000;
  live.current.dur = dur; live.current.w = bw || 1;
  const dragging = drag != null;
  useEffect(() => { Animated.spring(knobS, { toValue: dragging ? 1.8 : 1, friction: 5, tension: 160, useNativeDriver: true }).start(); }, [dragging]);
  useEffect(() => { if (dur && onDur) onDur(Math.round(dur)); }, [dur]);
  useEffect(() => {
    if (dragging) return;
    const base = dur ? clamp01(pos / dur) : 0;
    const jumped = Math.abs(pos - live.current.lastPos) > 2500; // seek or new song
    live.current.lastPos = pos;
    f.setValue(base);
    if (playing && !jumped && dur) Animated.timing(f, { toValue: clamp01((pos + 1000 * (rate || 1)) / dur), duration: 1000, easing: Easing.linear, useNativeDriver: true }).start();
  }, [p.position, p.duration, playing, dragging]);
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => { const L = live.current; L.x0 = e.nativeEvent.locationX; const v = clamp01(L.x0 / L.w); f.setValue(v); setDrag(v); },
    onPanResponderMove: (_, gs) => { const L = live.current; const v = clamp01((L.x0 + gs.dx) / L.w); f.setValue(v); setDrag(v); },
    onPanResponderRelease: async (_, gs) => {
      const L = live.current;
      const v = clamp01((L.x0 + gs.dx) / L.w);
      try { if (L.dur) await TrackPlayer.seekTo((v * L.dur) / 1000); await new Promise((r) => setTimeout(r, 120)); await refresh(); } catch (e) {}
      setDrag(null);
    },
    onPanResponderTerminate: () => setDrag(null),
  })).current;
  const shown = dragging ? drag * dur : pos;
  return (
    <View style={{ alignSelf: 'stretch' }}>
      <View style={s.barHit} {...pan.panHandlers} onLayout={(e) => setBw(e.nativeEvent.layout.width)}>
        <View pointerEvents="none" style={s.bar}>
          <Animated.View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: bw, borderRadius: 3, overflow: 'hidden', transform: [{ translateX: f.interpolate({ inputRange: [0, 1], outputRange: [-bw, 0] }) }] }}>
            <LinearGradient colors={[art[0], art[1]]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ flex: 1 }} />
          </Animated.View>
        </View>
        <Animated.View pointerEvents="none" style={[s.knob, { left: 0, shadowColor: accent, transform: [{ translateX: f.interpolate({ inputRange: [0, 1], outputRange: [-7, bw - 7] }) }, { scale: knobS }] }]} />
      </View>
      <View style={s.times}>
        <Text style={s.time}>{fmt(shown)}</Text>
        <Text style={s.time}>-{fmt(dur - shown)}</Text>
      </View>
    </View>
  );
});

const MiniBar = ({ accent, playing }) => {
  const [p] = useProg(playing);
  const pct = p.duration ? clamp01(p.position / p.duration) * 100 : 0;
  return (
    <View style={{ height: 3, marginHorizontal: 16, marginBottom: 8, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.16)', overflow: 'hidden' }}>
      <View style={{ height: 3, width: `${pct}%`, borderRadius: 2, backgroundColor: accent }} />
    </View>
  );
};

/* ---------- persistent now-playing bar (Spotify style) ---------- */
const MiniPlayer = ({ cur, playing, accent, onToggle, onPrev, onNext, onOpen }) => {
  const v = useVal(cur ? 1 : 0);
  useEffect(() => { Animated.spring(v, { toValue: cur ? 1 : 0, friction: 8, tension: 70, useNativeDriver: true }).start(); }, [!!cur]);
  if (!cur) return null;
  return (
    <Animated.View style={{ marginTop: 8, opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [90, 0] }) }] }}>
      <Glass intensity={60} style={{ borderRadius: 24 }}>
        <Tap onPress={onOpen} scaleTo={0.985} style={{ flexDirection: 'row', alignItems: 'center', padding: 8, paddingRight: 8 }}>
          {cur.cover
            ? <Image resizeMethod="resize" fadeDuration={0} source={{ uri: cur.cover }} style={{ width: 46, height: 46, borderRadius: 13 }} />
            : <LinearGradient colors={pal(cur.name)} style={{ width: 46, height: 46, borderRadius: 13, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#fff', fontSize: 18 }}>♪</Text></LinearGradient>}
          <Swap k={cur.name} style={{ flex: 1, marginHorizontal: 12 }}>
            <Text numberOfLines={1} style={{ color: '#fff', fontSize: 15, fontWeight: '700' }}>{cur.name}</Text>
            <Text numberOfLines={1} style={{ color: 'rgba(255,255,255,0.6)', fontSize: 12, marginTop: 2 }}>{cur.artist || 'Unknown artist'}</Text>
          </Swap>
          <Tap onPress={onPrev} haptic nudge={-6} scaleTo={0.85} hitSlop={6} style={{ width: 38, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <SkipIcon dir="l" c="#fff" s={11} />
          </Tap>
          <Tap onPress={onToggle} haptic scaleTo={0.88} style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', marginHorizontal: 2 }}>
            <Pop k={playing} from={0.5}>{playing ? <PauseIcon c="#1b1740" s={13} /> : <PlayIcon c="#1b1740" s={13} />}</Pop>
          </Tap>
          <Tap onPress={onNext} haptic nudge={6} scaleTo={0.85} hitSlop={6} style={{ width: 38, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <SkipIcon dir="r" c="#fff" s={11} />
          </Tap>
        </Tap>
        <MiniBar accent={accent} playing={playing} />
      </Glass>
    </Animated.View>
  );
};

/* ---------- in-app update popup ---------- */
const UpdateModal = ({ upd, accent, onClose }) => {
  const [phase, setPhase] = useState('idle'); // idle | downloading | done | error
  const [pr, setPr] = useState(0);
  const [err, setErr] = useState('');
  const [res, setRes] = useState(null);
  useEffect(() => { setPhase('idle'); setPr(0); setErr(''); setRes(null); }, [upd && upd.version]);
  if (!upd) return null;
  const busy = phase === 'downloading';
  const go = async () => {
    setPhase('downloading'); setErr(''); setPr(0);
    try { setRes(await downloadAndInstall(upd, (p) => setPr(Math.round(p * 100) / 100))); setPhase('done'); }
    catch (e) { setErr(String((e && e.message) || e)); setPhase('error'); }
  };
  const notes = String(upd.notes || '').replace(/\r/g, '').replace(/^ {0,3}[#>]+ ?/gm, '').replace(/[*`]/g, '').trim().slice(0, 700);
  const mb = upd.size ? ` · ${(upd.size / 1048576).toFixed(1)} MB` : '';
  return (
    <Modal hardwareAccelerated visible transparent animationType="fade" onRequestClose={busy ? () => {} : onClose}>
      <View style={s.updBack}>
        <Glass intensity={80} style={{ borderRadius: 28, width: '100%', maxWidth: 380, padding: 22 }}>
          <Text style={s.updKick}>UPDATE AVAILABLE</Text>
          <Text style={s.updTitle}>MP3 Nano {upd.version}</Text>
          <Text style={[s.updVer, { color: accent }]}>{`v${CURRENT}  →  ${upd.version}${mb}`}</Text>
          {!!notes && <ScrollView style={{ maxHeight: 130, marginTop: 14 }} nestedScrollEnabled><Text style={s.updNotes}>{notes}</Text></ScrollView>}
          {phase !== 'idle' && (
            <View style={{ marginTop: 18 }}>
              <View style={s.updTrack}><View style={[s.updFill, { width: `${Math.round(pr * 100)}%`, backgroundColor: accent }]} /></View>
              <Text style={s.updStatus}>
                {phase === 'downloading' ? `Downloading…  ${Math.round(pr * 100)}%` : phase === 'done' ? (Platform.OS !== 'web' ? 'Installer opened — tap Install to finish.' : res && res.mode === 'replaced' ? 'Updated. Close and reopen MP3 Nano to use the new version.' : `Saved to ${res && res.path ? res.path : 'your Downloads folder'}. Extract it to update.`) : `Couldn’t update: ${err}`}
              </Text>
            </View>
          )}
          <View style={{ flexDirection: 'row', marginTop: 20 }}>
            <Tap disabled={busy} onPress={onClose} style={[s.updBtn, s.updGhost, busy && { opacity: 0.4 }]}><Text style={s.updGhostT}>{phase === 'done' ? 'Close' : 'Later'}</Text></Tap>
            {phase === 'error' && <Tap onPress={() => Linking.openURL(upd.page || RELEASES_URL).catch(() => {})} style={[s.updBtn, s.updGhost, { marginLeft: 10 }]}><Text style={s.updGhostT}>Browser</Text></Tap>}
            {phase !== 'done' && <Tap disabled={busy} haptic onPress={go} style={[s.updBtn, { backgroundColor: '#fff', marginLeft: 10 }, busy && { opacity: 0.5 }]}><Text style={s.updGoT}>{phase === 'error' ? 'Retry' : busy ? 'Downloading' : 'Download'}</Text></Tap>}
          </View>
        </Glass>
      </View>
    </Modal>
  );
};

const Pill = ({ on, label, onPress }) => {
  const v = useVal(on ? 1 : 0);
  useEffect(() => { Animated.timing(v, { toValue: on ? 1 : 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(); }, [on]);
  return (
    <Tap onPress={onPress} style={[s.pill, { overflow: 'hidden' }]}>
      <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#fff', opacity: v, transform: [{ scaleX: v.interpolate({ inputRange: [0, 1], outputRange: [0.2, 1] }) }] }} />
      <Text style={[s.pillT, on && s.pillTOn]}>{label}</Text>
    </Tap>
  );
};

const SRow = ({ label, value, onPress, right, danger }) => (
  <Tap disabled={!onPress} onPress={onPress} activeOpacity={0.6} style={s.setRow}>
    <Text style={[s.setL, danger && { color: '#ff6b6b' }]}>{label}</Text>
    {right || (value != null ? <Text style={s.setV}>{value}</Text> : null)}
  </Tap>
);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (ts) => { const d = new Date(ts); return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; };
// Label under a bar of the 7-day chart: '' for no listening, '<1m' under a minute (it used to say '0m' next to a visible bar),
// and hours as soon as the minutes would round up to 60 (it used to say '60m' but '1.0h' a moment later).
const dayLabel = (ms) => {
  if (!ms) return '';
  if (ms < 60000) return '<1m';
  const m = Math.round(ms / 60000);
  return m >= 60 ? (ms / 3600000).toFixed(1) + 'h' : m + 'm';
};
const plural = (n, w, pl) => `${n} ${n === 1 ? w : (pl || w + 's')}`;

const BarsIcon = () => (
  <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 18 }}>
    {[9, 17, 12].map((h, i) => <View key={i} style={{ width: 4, height: h, borderRadius: 2, backgroundColor: '#fff', marginHorizontal: 1.5 }} />)}
  </View>
);

const Tile = ({ v, l }) => (
  <View style={s.tile}><Text style={s.tileV} numberOfLines={1}>{v}</Text><Text style={s.tileL}>{l}</Text></View>
);

const RankRow = ({ n, title, sub, right }) => (
  <View style={s.rank}>
    <Text style={s.rankN}>{n}</Text>
    <View style={{ flex: 1 }}>
      <Text style={s.rankT} numberOfLines={1}>{title}</Text>
      {!!sub && <Text style={s.rankSub} numberOfLines={1}>{sub}</Text>}
    </View>
    <Text style={s.rankR}>{right}</Text>
  </View>
);

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// One year's numbers, inside the stats sheet.
const YearStats = ({ Y, accent, onWrapped }) => (
  <View>
    {Y.totalMs > 0 && wrappedReady(Y.year) && <Tap onPress={() => onWrapped(Y.year)} style={[s.mvBtn, { backgroundColor: accent, alignSelf: 'center', marginTop: 8 }]}><Text style={s.mvBtnT}>▶ Play your {Y.year} Wrapped</Text></Tap>}
    {Y.year === new Date().getFullYear() && !wrappedReady(Y.year) && <Text style={s.stSince}>Your {Y.year} Wrapped arrives on December 25.</Text>}
    <Text style={s.stKick}>LISTENING TIME IN {Y.year}</Text>
    <Text style={[s.stBig, { color: accent }]}>{fmtDur(Y.totalMs)}</Text>
    <Text style={s.stSince}>{plural(Y.plays, 'play')}  ·  {plural(Y.activeDays, 'day')} with music</Text>
    <View style={s.tiles}>
      <Tile v={String(Y.uniqueSongs)} l="Songs" />
      <Tile v={String(Y.uniqueArtists)} l="Artists" />
      <Tile v={plural(Y.longestStreak, 'day')} l="Longest streak" />
      <Tile v={Y.bestDay ? fmtDur(Y.bestDay.ms) : '–'} l={Y.bestDay ? `Best day (${MONTH_NAMES[Number(Y.bestDay.day.slice(5, 7)) - 1].slice(0, 3)} ${Number(Y.bestDay.day.slice(8))})` : 'Best day'} />
      <Tile v={Y.topMonth ? MONTH_NAMES[Y.topMonth.month] : '–'} l="Top month" />
    </View>
    {!Y.topSong && <Text style={s.stEmpty}>No song details were saved for this year.</Text>}
    {Y.topSong && <Text style={s.stSec}>TOP 5 SONGS</Text>}
    {Y.topSongs.map((t, i) => <RankRow key={t.id} n={i + 1} title={t.name} sub={t.artist || 'Unknown artist'} right={`${fmtDur(t.ms)}  ·  ${t.plays}×`} />)}
    {Y.topArtist && <Text style={s.stSec}>TOP 5 ARTISTS</Text>}
    {Y.topArtists.map((a, i) => <RankRow key={a.name} n={i + 1} title={a.name} sub={plural(a.songs, 'song')} right={`${fmtDur(a.ms)}  ·  ${a.plays}×`} />)}
    {Y.topAlbum && <Text style={s.stSec}>TOP 5 ALBUMS</Text>}
    {Y.topAlbums.map((a, i) => <RankRow key={a.name + a.artist} n={i + 1} title={a.name} sub={a.artist || 'Unknown artist'} right={`${fmtDur(a.ms)}  ·  ${a.plays}×`} />)}
  </View>
);

// What is playing and what comes after it: first the songs added with "Play next", then the rest of the list.
const QueueSheet = ({ visible, onClose, queued, onPlay, onRemove, onClear }) => {
  const [data, setData] = useState(null);
  const winH = useWindowDimensions().height;
  const refresh = useRef(() => {});
  useEffect(() => {
    if (!visible) { setData(null); return; }
    let on = true;
    refresh.current = async () => {
      try {
        const q = await TrackPlayer.getQueue();
        const ci = await TrackPlayer.getActiveTrackIndex();
        if (!on || ci == null) return;
        const up = q.slice(ci + 1);
        setData({ now: q[ci], waiting: up.filter((x) => queued.current.has(x.id)), rest: up.filter((x) => !queued.current.has(x.id)) });
      } catch (e) {}
    };
    refresh.current();
    const id = setInterval(() => refresh.current(), 1000);
    return () => { on = false; clearInterval(id); };
  }, [visible]);
  if (!visible) return null;
  const act = (p) => p.then(() => refresh.current());
  const row = (t) => (
    <View key={t.id} style={s.folderRow}>
      <Tap onPress={() => act(onPlay(t.id))} style={{ flex: 1, marginRight: 12 }}>
        <Text style={s.setL} numberOfLines={1}>{t.title || 'Unknown'}</Text>
        <Text style={s.rowSub} numberOfLines={1}>{t.artist || 'Unknown artist'}</Text>
      </Tap>
      <Tap onPress={() => act(onRemove(t.id))} hitSlop={10}><Text style={s.folderX}>✕</Text></Tap>
    </View>
  );
  return (
    <Modal hardwareAccelerated visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.sheetBack}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={s.sheet}>
          <Glass intensity={70} style={{ borderTopLeftRadius: 26, borderTopRightRadius: 26, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, overflow: 'hidden' }}>
            <View style={s.sheetHead}>
              <Text style={s.sheetT}>Queue</Text>
              <Tap onPress={onClose} hitSlop={10}><Text style={s.back}>Done</Text></Tap>
            </View>
            <ScrollView style={{ maxHeight: Math.min(560, winH * 0.75) }} contentContainerStyle={{ paddingBottom: 28 }} nestedScrollEnabled>
              {!data ? <Text style={[s.stEmpty, { paddingHorizontal: 22 }]}>Nothing is playing.</Text> : <View>
                <Text style={s.setSec}>NOW PLAYING</Text>
                <SRow label={data.now.title || 'Unknown'} />
                <Text style={s.setSec}>NEXT IN QUEUE</Text>
                {data.waiting.length ? data.waiting.map(row) : <Text style={[s.rowSub, { paddingHorizontal: 22 }]}>Hold a song and choose "Play next" to add it here.</Text>}
                {data.waiting.length > 0 && <SRow label="Clear queue" danger onPress={() => act(onClear())} />}
                {data.rest.length > 0 && <Text style={s.setSec}>AFTER THAT</Text>}
                {data.rest.slice(0, 100).map(row)}
                {data.rest.length > 100 && <Text style={[s.rowSub, { paddingHorizontal: 22 }]}>+ {data.rest.length - 100} more</Text>}
              </View>}
            </ScrollView>
          </Glass>
        </View>
      </View>
    </Modal>
  );
};

// Developer settings: hidden until the version row in Settings is tapped 5 times. For debugging and testing.
const DEV_FILE = FileSystem.documentDirectory + 'dev.json';
const DEV_TAPS = 5;

const DevSheet = ({ visible, onClose, onLock, onWrapped, libraryFile, songCount }) => {
  const [info, setInfo] = useState(null);
  const [showQueue, setShowQueue] = useState(false);
  const [note, setNote] = useState('');
  const winH = useWindowDimensions().height;
  useEffect(() => {
    if (!visible) { setInfo(null); setShowQueue(false); setNote(''); return; }
    let on = true;
    const size = (uri) => FileSystem.getInfoAsync(uri).then((r) => (r.exists && r.size != null ? `${(r.size / 1024).toFixed(1)} KB` : '–'), () => '–');
    const refresh = async () => {
      try {
        await loadStats();
        const [q, i, t, p, st, lib, stats, resume] = await Promise.all([
          TrackPlayer.getQueue(), TrackPlayer.getActiveTrackIndex(), TrackPlayer.getActiveTrack(), TrackPlayer.getProgress(),
          TrackPlayer.getPlaybackState(), size(libraryFile), size(FileSystem.documentDirectory + 'stats.json'), size(RESUME),
        ]);
        if (on) setInfo({ q, i, t, p, state: st.state, lib, stats, resume, test: statsYears().includes(TEST_YEAR) });
      } catch (e) { if (on) setNote(`Couldn't read the player: ${e && e.message}`); }
    };
    refresh();
    const id = setInterval(refresh, 1000);
    return () => { on = false; clearInterval(id); };
  }, [visible]);
  if (!visible) return null;
  const run = async (fn, done) => { try { await fn(); setNote(done); } catch (e) { setNote(`Failed: ${e && e.message}`); } };
  const nearEnd = () => run(async () => {
    const { duration } = await TrackPlayer.getProgress();
    if (!duration) throw new Error('nothing is loaded');
    await TrackPlayer.seekTo(Math.max(0, duration - 10));
  }, 'Jumped to 10 seconds before the end');
  const n = info && info.i != null ? info.i : -1;
  const from = Math.max(0, n - 20);
  return (
    <Modal hardwareAccelerated visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.sheetBack}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={s.sheet}>
          <Glass intensity={70} style={{ borderTopLeftRadius: 26, borderTopRightRadius: 26, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, overflow: 'hidden' }}>
            <View style={s.sheetHead}>
              <Text style={s.sheetT}>Developer settings</Text>
              <Tap onPress={onClose} hitSlop={10}><Text style={s.back}>Done</Text></Tap>
            </View>
            <ScrollView style={{ maxHeight: Math.min(560, winH * 0.75) }} contentContainerStyle={{ paddingBottom: 28 }} nestedScrollEnabled>
              {note ? <Text style={[s.rowSub, { paddingHorizontal: 22 }]}>{note}</Text> : null}
              <Text style={s.setSec}>PLAYER</Text>
              <SRow label="State" value={info ? String(info.state) : '…'} />
              <SRow label="Queue position" value={info ? `${n + 1} of ${info.q.length}` : '…'} />
              <SRow label="Position" value={info ? `${(info.p.position || 0).toFixed(1)}s / ${(info.p.duration || 0).toFixed(1)}s` : '…'} />
              {info && info.t ? <Text selectable style={[s.rowSub, { paddingHorizontal: 22 }]}>{info.t.id}</Text> : null}
              <SRow label="Jump to 10s before end" value="›" onPress={nearEnd} />
              <SRow label={showQueue ? 'Hide queue' : 'Show queue'} value="›" onPress={() => setShowQueue(!showQueue)} />
              {showQueue && info ? <View style={{ paddingHorizontal: 22 }}>
                {info.q.slice(from, from + 100).map((t, k) => <RankRow key={`${from + k}:${t.id}`} n={from + k + 1} title={`${from + k === n ? '▶ ' : ''}${t.title || 'Unknown'}`} sub={t.artist || 'Unknown artist'} right="" />)}
              </View> : null}

              <Text style={s.setSec}>WRAPPED TESTING</Text>
              <SRow label="Play Wrapped (this year)" value="›" onPress={() => { const y = new Date().getFullYear(); if (summarizeYear(y).totalMs) onWrapped(y); else setNote(`No listening saved for ${y} yet. Try the test data.`); }} />
              <SRow label="Play Wrapped (test data)" value="›" onPress={() => run(async () => { await setTestYear(true); onWrapped(TEST_YEAR); }, '')} />
              <SRow label={`Add test year (${TEST_YEAR})`} value="›" onPress={() => run(() => setTestYear(true), `Added. Open Listening stats and pick ${TEST_YEAR}.`)} />
              {info && info.test ? <SRow label="Remove test year" danger onPress={() => run(() => setTestYear(false), 'Test year removed')} /> : null}

              <Text style={s.setSec}>APP</Text>
              <SRow label="Version" value={`v${CURRENT}`} />
              <SRow label="Platform" value={`${Platform.OS}${Platform.Version ? ' ' + Platform.Version : ''}`} />
              <SRow label="Songs in library" value={String(songCount)} />
              <SRow label="Library file" value={info ? info.lib : '…'} />
              <SRow label="Stats file" value={info ? info.stats : '…'} />
              <SRow label="Resume file" value={info ? info.resume : '…'} />
              <SRow label="Hide developer settings" danger onPress={onLock} />
            </ScrollView>
          </Glass>
        </View>
      </View>
    </Modal>
  );
};

// Memoised so the player's twice-a-second re-renders don't touch it; numbers refresh every few seconds.
const StatsSheet = React.memo(({ visible, onClose, onWrapped, accent, libUris }) => {
  const [S, setS] = useState(null);
  const [full, setFull] = useState(null); // 'songs' | 'artists' | a year (number) | null
  const [lim, setLim] = useState(40); // rows of the full lists drawn so far (up to 300); more are added while scrolling, so opening them is instant
  const sc = useRef(null);
  const openFull = (k) => { setFull(k); setLim(40); sc.current && sc.current.scrollTo({ y: 0, animated: false }); };
  const winH = useWindowDimensions().height;
  useEffect(() => {
    if (!visible) { setS(null); setFull(null); setLim(40); return; }
    let on = true;
    const refresh = () => on && setS((prev) => { const n = summarize(); return prev && prev.totalMs === n.totalMs && prev.plays === n.plays && prev.today === n.today ? prev : n; });
    loadStats().then(refresh);
    const id = setInterval(refresh, 3000);
    return () => { on = false; clearInterval(id); };
  }, [visible]);
  const Y = useMemo(() => (S && typeof full === 'number' ? summarizeYear(full) : null), [S, full]);
  if (!visible) return null;
  const max = S ? Math.max(1, ...S.last7.map((d) => d.ms)) : 1;
  const reset = () => Alert.alert('Reset listening stats?', 'This clears your total listening time, play counts and charts. Your songs are not touched.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Reset', style: 'destructive', onPress: () => resetStats() },
  ]);
  return (
    <Modal hardwareAccelerated visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.sheetBack}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={s.sheet}>
          <Glass intensity={70} style={{ borderTopLeftRadius: 26, borderTopRightRadius: 26, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, overflow: 'hidden' }}>
            <View style={s.sheetHead}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                {full ? <Tap onPress={() => openFull(null)} hitSlop={10} style={{ marginRight: 12 }}><Text style={[s.back, { fontSize: 30, lineHeight: 32 }]}>‹</Text></Tap> : null}
                <Text style={s.sheetT}>{Y ? `Your ${Y.year}` : full === 'songs' ? 'All songs' : full === 'artists' ? 'All artists' : 'Listening stats'}</Text>
              </View>
              <Tap onPress={onClose} hitSlop={10}><Text style={s.back}>Done</Text></Tap>
            </View>
            <ScrollView ref={sc} scrollEventThrottle={100} onScroll={full && !Y ? (e) => { const m = e.nativeEvent; if (m.contentOffset.y + m.layoutMeasurement.height > m.contentSize.height - 500) setLim((l) => (l >= 300 ? l : l + 40)); } : undefined} style={{ maxHeight: Math.min(560, winH * 0.75) }} nestedScrollEnabled bounces overScrollMode="always" contentContainerStyle={{ paddingHorizontal: 22, paddingBottom: 28 }}>
              {!S ? <Text style={s.stEmpty}>Loading…</Text> : Y ? <YearStats Y={Y} accent={accent} onWrapped={onWrapped} /> : full ? <View>
                <Text style={s.stKick}>{full === 'songs' ? `${S.allSongs.length} SONGS  ·  MOST LISTENED FIRST` : `${S.allArtists.length} ARTISTS  ·  MOST LISTENED FIRST`}</Text>
                {full === 'songs'
                  ? S.allSongs.slice(0, Math.min(300, lim)).map((t, i) => <RankRow key={t.id} n={i + 1} title={t.name} sub={t.artist || 'Unknown artist'} right={`${fmtDur(t.ms)}  ·  ${t.plays}×`} />)
                  : S.allArtists.slice(0, Math.min(300, lim)).map((a, i) => <RankRow key={a.name} n={i + 1} title={a.name} sub={plural(a.songs, 'song')} right={`${fmtDur(a.ms)}  ·  ${a.plays}×`} />)}
              </View> : <View>
              <Text style={s.stKick}>TOTAL LISTENING TIME</Text>
              <Text style={[s.stBig, { color: accent }]}>{fmtDur(S.totalMs)}</Text>
              <Text style={s.stSince}>
                {S.totalMs >= 86400000 ? `${(S.totalMs / 86400000).toFixed(1)} days  ·  ` : ''}{plural(S.plays, 'play')}  ·  since {fmtDate(S.since)}
              </Text>

              {S.totalMs === 0 ? (
                <Text style={s.stEmpty}>Play some music and your stats will show up here.</Text>
              ) : (
                <View>
                  <View style={s.tiles}>
                    <Tile v={fmtDur(S.today)} l="Today" />
                    <Tile v={fmtDur(S.week)} l="Last 7 days" />
                    <Tile v={fmtDur(S.month)} l="Last 30 days" />
                    <Tile v={fmtDur(S.avgDay)} l="Daily average" />
                    <Tile v={plural(S.streak, 'day')} l="Listening streak" />
                    <Tile v={fmtDur(S.bestDay)} l="Best day" />
                    <Tile v={`${libUris.size ? S.allSongs.filter((t) => libUris.has(t.id)).length : S.uniqueSongs}${libUris.size ? ` / ${libUris.size}` : ''}`} l="Songs played" />
                    <Tile v={S.plays ? fmtDur(S.totalMs / S.plays) : '–'} l="Avg per play" />
                  </View>

                  <Text style={s.stSec}>LAST 7 DAYS</Text>
                  <View style={s.chart}>
                    {S.last7.map((d, i) => (
                      <View key={i} style={s.chartCol}>
                        <View style={s.chartBarWrap}>
                          <View style={[s.chartBar, { height: Math.max(4, (d.ms / max) * 70), backgroundColor: d.today ? accent : 'rgba(255,255,255,0.35)' }]} />
                        </View>
                        <Text style={[s.chartL, d.today && { color: '#fff', fontWeight: '800' }]}>{d.label}</Text>
                        <Text style={s.chartV}>{dayLabel(d.ms)}</Text>
                      </View>
                    ))}
                  </View>

                  {S.topSongs.length > 0 && <View style={s.stSecRow}><Text style={[s.stSec, { marginTop: 0, marginBottom: 0 }]}>TOP SONGS</Text><Tap onPress={() => openFull('songs')} hitSlop={8}><Text style={[s.stAll, { color: accent }]}>View all ›</Text></Tap></View>}
                  {S.topSongs.map((t, i) => (
                    <RankRow key={t.id} n={i + 1} title={t.name} sub={t.artist || 'Unknown artist'} right={`${fmtDur(t.ms)}  ·  ${t.plays}×`} />
                  ))}

                  {S.topArtists.length > 0 && <View style={s.stSecRow}><Text style={[s.stSec, { marginTop: 0, marginBottom: 0 }]}>TOP ARTISTS</Text><Tap onPress={() => openFull('artists')} hitSlop={8}><Text style={[s.stAll, { color: accent }]}>View all ›</Text></Tap></View>}
                  {S.topArtists.map((a, i) => (
                    <RankRow key={a.name} n={i + 1} title={a.name} sub={plural(a.songs, 'song')} right={`${fmtDur(a.ms)}  ·  ${a.plays}×`} />
                  ))}

                  <Tap onPress={reset} style={{ marginTop: 22 }}><Text style={[s.setL, { color: '#ff6b6b' }]}>Reset listening stats</Text></Tap>
                </View>
              )}
              {S.years.length > 0 && <Text style={s.stSec}>BY YEAR</Text>}
              {S.years.map((y) => (
                <Tap key={y} onPress={() => openFull(y)} style={s.stSecRow}><Text style={s.setL}>{y === TEST_YEAR ? `${y} (test data)` : y}</Text><Text style={[s.stAll, { color: accent }]}>View ›</Text></Tap>
              ))}
              </View>}
            </ScrollView>
          </Glass>
        </View>
      </View>
    </Modal>
  );
});

// One line of timed lyrics. Memoised: the sheet updates every time the sung line changes, and only the lines whose state changed redraw.
const LrcLine = React.memo(({ i, t, text, mode, onSeek, onLay }) => (
  <Pressable onPress={() => onSeek(t)} onLayout={(e) => onLay(i, e.nativeEvent.layout.y)}>
    <Text style={[s.lrcLine, mode === 2 ? s.lrcOn : mode === 1 ? s.lrcPast : null, !text && { opacity: 0.4 }]}>{text || '♪'}</Text>
  </Pressable>
));

// Lyrics: read from the song's own tags, or found online (LRCLIB). Either way they are a small text file next to the song.
// onFind(track) looks the song up online and resolves { status, text }, see lyrics.js. `auto`: search by itself when the song has none yet.
const LyricsSheet = React.memo(({ track, onClose, onFind, auto }) => {
  const [text, setText] = useState('');
  const [phase, setPhase] = useState('loading'); // loading | shown | searching | none | offline | instrumental
  const [online, setOnline] = useState(false);
  const [searched, setSearched] = useState(false); // an online search for this song has finished
  const [cur, setCur] = useState(-1); // line being sung (timed lyrics only)
  const run = useRef(null);
  const scroller = useRef(null);
  const ys = useRef([]);          // top of every line, measured as it lays out
  const holdUntil = useRef(0);    // the person is scrolling by hand: don't pull the view back until this time
  const curRef = useRef(-1);      // current line, readable from the layout callback
  const placed = useRef(false);   // the view has been put on the current line at least once for this song
  curRef.current = cur;
  const winH = useWindowDimensions().height;
  const uri = track && track.uri;
  const lines = useMemo(() => parseLrc(text), [text]);
  const synced = useMemo(() => isSynced(text), [text]);
  useEffect(() => {
    if (!track) return;
    let on = true;
    setText(''); setSearched(false); setCur(-1); ys.current = []; placed.current = false; setOnline(track.lyrSrc === 'online');
    run.current = async () => {
      setPhase('searching');
      const r = await onFind(track);
      if (!on) return;
      setSearched(true);
      if (r.status === 'found') { setText(r.text); setOnline(true); setPhase('shown'); }
      else setPhase(r.status === 'error' ? 'offline' : r.status === 'instrumental' ? 'instrumental' : 'none');
    };
    if (track.lyrics) {
      setPhase('loading');
      FileSystem.readAsStringAsync(track.lyrics).then((t) => {
        if (!on) return;
        setText(t || ''); setPhase(t ? 'shown' : 'none');
        // plain lyrics: once, quietly look for a timed version so the song can be followed line by line
        if (t && !isSynced(t) && auto && !track.lyrSyncTried) {
          onFind(track, true).then((r) => { if (on && r && r.status === 'found') { setText(r.text); setOnline(true); } }, () => {});
        }
      }, () => { if (on) setPhase('none'); });
    } else if (auto && !track.lyrOnline) run.current();
    else setPhase('none');
    return () => { on = false; };
  }, [uri]);

  // follow the song: ask the player where it is a few times a second (only for the song that is really playing)
  useEffect(() => {
    if (!track || phase !== 'shown' || !synced) return;
    let on = true;
    const tick = async () => {
      try {
        const at = await TrackPlayer.getActiveTrack();
        if (!on || !at || at.id !== track.uri) return;
        const pr = await TrackPlayer.getProgress();
        if (on) setCur(activeLine(lines, pr.position * 1000 + 150));
      } catch (e) {}
    };
    tick();
    const id = setInterval(tick, 300);
    return () => { on = false; clearInterval(id); };
  }, [uri, phase, synced, lines]);

  // keep the current line about a third of the way down, like Spotify
  useEffect(() => {
    if (cur < 0 || Date.now() < holdUntil.current) return;
    const y = ys.current[cur];
    if (y != null && scroller.current) { scroller.current.scrollTo({ y: Math.max(0, y - winH * 0.18), animated: placed.current }); placed.current = true; }
  }, [cur]);

  const seekTo = async (ms) => {
    try {
      const at = await TrackPlayer.getActiveTrack();
      if (at && at.id === track.uri) { await TrackPlayer.seekTo(ms / 1000); holdUntil.current = 0; progForce(); }
    } catch (e) {}
  };
  const seekRef = useRef(null); seekRef.current = seekTo;
  const seekLine = useCallback((ms) => seekRef.current && seekRef.current(ms), []);
  const winRef = useRef(winH); winRef.current = winH;
  const layLine = useCallback((i, y) => {
    ys.current[i] = y;
    // opened mid-song: the line was current before it was measured, so put the view on it now (no animation)
    if (i === curRef.current && !placed.current && scroller.current) { placed.current = true; scroller.current.scrollTo({ y: Math.max(0, y - winRef.current * 0.18), animated: false }); }
  }, []);
  if (!track) return null;
  const again = (label) => <Tap onPress={() => run.current && run.current()} style={{ marginTop: 6 }}><Text style={[s.setL, { fontWeight: '700' }]}>{label}</Text></Tap>;
  const holdScroll = () => { holdUntil.current = Date.now() + 4000; };
  return (
    <Modal hardwareAccelerated visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={s.sheetBack}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={s.sheet}>
          <Glass intensity={70} style={{ borderTopLeftRadius: 26, borderTopRightRadius: 26, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, overflow: 'hidden' }}>
            <View style={s.sheetHead}>
              <View style={{ flex: 1, paddingRight: 12 }}>
                <Text style={s.sheetT} numberOfLines={1}>{track.name}</Text>
                {!!track.artist && <Text style={s.rowSub} numberOfLines={1}>{track.artist}</Text>}
              </View>
              <Tap onPress={onClose} hitSlop={10}><Text style={s.back}>Done</Text></Tap>
            </View>
            <ScrollView ref={scroller} onScrollBeginDrag={holdScroll} onMomentumScrollBegin={holdScroll} scrollEventThrottle={64}
              style={{ maxHeight: synced && phase === 'shown' ? winH * 0.7 : Math.min(560, winH * 0.75) }} nestedScrollEnabled bounces overScrollMode="always" contentContainerStyle={{ paddingHorizontal: 22, paddingBottom: synced && phase === 'shown' ? winH * 0.3 : 28 }}>
              {phase === 'shown' ? (synced ? <View>
                {lines.map((l, i) => <LrcLine key={i} i={i} t={l.t} text={l.text} mode={i === cur ? 2 : i < cur ? 1 : 0} onSeek={seekLine} onLay={layLine} />)}
                {online && <Text style={s.lyricsSrc}>Lyrics from LRCLIB</Text>}
              </View> : <View>
                <Text style={s.lyrics} selectable>{stripTimestamps(text)}</Text>
                {online && <Text style={s.lyricsSrc}>Lyrics from LRCLIB</Text>}
              </View>)
                : phase === 'searching' ? <Text style={s.stEmpty}>Searching online…</Text>
                : phase === 'loading' ? <Text style={s.stEmpty}>Loading…</Text>
                : phase === 'instrumental' ? <Text style={s.stEmpty}>This song is instrumental.</Text>
                : phase === 'offline' ? <View><Text style={s.stEmpty}>Couldn't reach the lyrics service. Check your connection.</Text>{again('Try again')}</View>
                : <View><Text style={s.stEmpty}>{searched || track.lyrOnline ? 'No lyrics found for this song.' : 'No lyrics in this song.'}</Text>{again('Search online')}</View>}
            </ScrollView>
          </Glass>
        </View>
      </View>
    </Modal>
  );
});

// Bottom sheet of actions. Each action closes the sheet first, then runs (so any follow-up modal opens cleanly).
const ActionSheet = ({ data, onClose }) => !data ? null : (
  <Modal hardwareAccelerated visible transparent animationType="slide" onRequestClose={onClose}>
    <Pressable style={s.sheetBack} onPress={onClose}>
      <Pressable style={s.sheet} onPress={() => {}}>
        <Glass intensity={70} style={{ borderTopLeftRadius: 26, borderTopRightRadius: 26, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, overflow: 'hidden' }}>
          <View style={[s.sheetHead, { paddingBottom: 10 }]}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={s.sheetT} numberOfLines={1}>{data.title}</Text>
              {!!data.sub && <Text style={s.rowSub} numberOfLines={1}>{data.sub}</Text>}
            </View>
          </View>
          <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ paddingBottom: 24 }}>
            {data.items.map((it, n) => (
              <SRow key={`${n}:${it.label}`} label={it.label} value={it.value} danger={it.danger} onPress={() => { onClose(); setTimeout(it.onPress, 250); }} />
            ))}
          </ScrollView>
        </Glass>
      </Pressable>
    </Pressable>
  </Modal>
);

/* ---------- list rows: memoised, so a tick or a favourite toggle only re-renders the rows that changed ---------- */
const keyOf = (x) => (x.isGroup ? 'g:' + (x.fkey != null ? x.fkey : x.gkey) : x.uri);

/* ---------- folders: where each song came from ---------- */
// A song imported from a folder remembers its source URI (content://…/tree/<root>/document/<root>/<sub>/<file>).
// The folder is the part of the document path before the file name. Songs added one by one (no folder path) get ''.
// On desktop the source is a plain file:// URI, and the folder is the path before the file name.
// A URI with a stray "%" makes decodeURIComponent throw; fall back to the text as it is instead of failing the whole folder scan.
const safeDecode = (u) => { try { return decodeURIComponent(u); } catch (e) { return String(u); } };
const dirOf = (src) => {
  try {
    const raw = String(src || '');
    const d = decodeURIComponent(raw);
    // desktop: plain file:// URIs, the folder is simply the path before the file name
    if (/^file:\/\//i.test(d)) { const p = d.replace(/^file:\/\//i, ''); const i = p.lastIndexOf('/'); return i > 0 ? p.slice(0, i) : ''; }
    // split on the still-encoded URI: inside a document id a folder called "document" is "%2Fdocument%2F", only the real separator is a bare "/document/"
    const m = raw.indexOf('/document/');
    if (m < 0) return '';
    const doc = decodeURIComponent(raw.slice(m + 10));
    const i = doc.lastIndexOf('/');
    return i < 0 ? '' : doc.slice(0, i);
  } catch (e) { return ''; }
};
// "primary:Music/Rock/Live" -> { name: 'Live', path: 'Music/Rock' }
const dirLabel = (dir) => {
  if (!dir) return { name: 'Individual files', path: '' };
  const parts = dir.replace(/^[^/:]*:/, '').split('/').filter(Boolean);
  const name = parts.pop() || 'Storage';
  return { name, path: parts.join('/') };
};
// the tree root of a saved folder, in the same form dirOf uses ("primary:Music")
const rootOf = (uri) => {
  try {
    const raw = String(uri || '');
    const d = decodeURIComponent(raw);
    if (/^file:\/\//i.test(d)) return d.replace(/^file:\/\//i, '').replace(/\/+$/, ''); // desktop folder
    const a = raw.indexOf('/tree/');
    if (a < 0) return '';
    const rest = raw.slice(a + 6);
    const b = rest.indexOf('/document/'); // on the encoded URI, as in dirOf
    return decodeURIComponent(b < 0 ? rest : rest.slice(0, b));
  } catch (e) { return ''; }
};
const dragFlag = { uri: null }; // which row is being dragged; read by Cell so that row is drawn above its neighbours
const Cell = ({ item, style, children, onLayout }) => (
  <View onLayout={onLayout} style={[style, item && dragFlag.uri && keyOf(item) === dragFlag.uri ? { zIndex: 99, elevation: 99 } : null]}>{children}</View>
);
const DragHandle = ({ uri, pos, onStart, onMove, onEnd }) => {
  const live = useRef({}); live.current = { uri, pos, onStart, onMove, onEnd };
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => live.current.onStart(live.current.uri, live.current.pos),
    onPanResponderMove: (_, gs) => live.current.onMove(gs.dy, gs.moveY),
    onPanResponderRelease: () => live.current.onEnd(),
    onPanResponderTerminate: () => live.current.onEnd(),
  })).current;
  return <View {...pan.panHandlers} style={s.handle}><Text style={s.handleT}>≡</Text></View>;
};
const SongRow = React.memo(({ item, on, eq, mv, ro, pos, accent, plId, onPlay, onMore, onFav, onDS, onDM, onDE }) => (
  <Tap onPress={ro ? () => {} : () => onPlay(item.i)} onLongPress={ro ? undefined : () => onMore(item.i, plId)} activeOpacity={ro ? 1 : 0.6}
    style={[s.row, on && { backgroundColor: accent + '33', borderColor: accent + '66' }, mv && { backgroundColor: accent + '55', borderColor: accent }]}>
    {item.cover ? <Image resizeMethod="resize" fadeDuration={0} source={{ uri: item.cover }} style={s.thumb} /> : <LinearGradient colors={pal(item.name)} style={s.thumb}><Text style={s.thumbT}>♪</Text></LinearGradient>}
    <View style={s.rowMid}>
      <Text style={[s.rowT, on && s.rowTOn]} numberOfLines={1}>{item.name}</Text>
      <Text style={s.rowSub} numberOfLines={1}>{[item.artist, item.d ? fmt(item.d) : null].filter(Boolean).join('  ·  ') || ' '}</Text>
    </View>
    {eq && <Eq />}
    {ro
      ? <DragHandle uri={item.uri} pos={pos} onStart={onDS} onMove={onDM} onEnd={onDE} />
      : <Tap onPress={() => onFav(item.i)} hitSlop={8}><Pop k={item.fav} from={0.4}><Text style={[s.heartSm, item.fav && { color: accent }]}>{item.fav ? '♥' : '♡'}</Text></Pop></Tap>}
  </Tap>
), (a, b) => a.on === b.on && a.eq === b.eq && a.mv === b.mv && a.ro === b.ro && (!b.ro || a.pos === b.pos) && a.plId === b.plId && a.onPlay === b.onPlay
  && (a.accent === b.accent || (!b.on && !b.item.fav))
  && (a.item === b.item || (a.item.uri === b.item.uri && a.item.i === b.item.i && a.item.name === b.item.name && a.item.artist === b.item.artist
    && a.item.cover === b.item.cover && a.item.d === b.item.d && a.item.fav === b.item.fav)));

const GroupRow = React.memo(({ item, gtype, mv, ro, pos, accent, onOpen, onMore, onDS, onDM, onDE }) => {
  const count = `${item.count} ${item.count === 1 ? 'song' : 'songs'}`;
  const sub = item.isFolder ? [item.path, count, item.synced ? 'Synced' : ''].filter(Boolean).join('  ·  ') : item.isPlaylist ? count : gtype === 'album' ? [item.artists.size > 1 ? 'Various artists' : [...item.artists][0], count].filter(Boolean).join('  ·  ') : count;
  const icon = item.isFolder ? '▤' : item.isPlaylist ? '≡' : gtype === 'album' ? '◉' : '☺';
  return (
    <Tap onPress={ro ? () => {} : () => onOpen(item, gtype)} onLongPress={ro ? undefined : () => onMore(item)} activeOpacity={ro ? 1 : 0.6} style={[s.row, mv && { backgroundColor: accent + '55', borderColor: accent }]}>
      {item.cover ? <Image resizeMethod="resize" fadeDuration={0} source={{ uri: item.cover }} style={s.thumb} /> : <LinearGradient colors={pal(item.gkey)} style={s.thumb}><Text style={s.thumbT}>{icon}</Text></LinearGradient>}
      <View style={s.rowMid}>
        <Text style={s.rowT} numberOfLines={1}>{item.gkey}</Text>
        <Text style={s.rowSub} numberOfLines={1}>{sub}</Text>
      </View>
      {ro ? <DragHandle uri={keyOf(item)} pos={pos} onStart={onDS} onMove={onDM} onEnd={onDE} /> : <Text style={s.heartSm}>›</Text>}
    </Tap>
  );
});

const REPEAT = { off: RepeatMode.Off, all: RepeatMode.Queue, one: RepeatMode.Track };
const toRn = (x) => ({ id: x.uri, url: x.uri, title: x.name, artist: x.artist || 'Unknown artist', album: x.album, artwork: x.cover });
const shuffleArr = (a) => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
const setupPlayer = async () => {
  try { await TrackPlayer.setupPlayer({ autoHandleInterruptions: true }); } catch (e) { /* already initialised */ }
  await TrackPlayer.updateOptions({
    android: { appKilledPlaybackBehavior: AppKilledPlaybackBehavior.PausePlayback },
    capabilities: [Capability.Play, Capability.Pause, Capability.SkipToNext, Capability.SkipToPrevious, Capability.SeekTo],
    compactCapabilities: [Capability.SkipToPrevious, Capability.Play, Capability.Pause, Capability.SkipToNext],
    progressUpdateEventInterval: 1,
  });
};

function Player() {
  const [tracks, setTracks] = useState([]);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState('off');
  const [rate, setRate] = useState(1);
  const [sleep, setSleep] = useState(0);
  const [query, setQuery] = useState('');
  const [msg, setMsg] = useState('');
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState('all');
  const [sort, setSort] = useState('custom');
  const [sortMenu, setSortMenu] = useState(null); // where the Sort dropdown is open: { x, y }
  const [menu, setMenu] = useState(false);
  const [group, setGroup] = useState(null);
  const [settings, setSettings] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [devOn, setDevOn] = useState(false);       // developer settings unlocked (remembered)
  const [devOpen, setDevOpen] = useState(false);
  const [devLeft, setDevLeft] = useState(DEV_TAPS); // taps still needed on the version row
  const devTimer = useRef(null);
  const [wrappedYear, setWrappedYear] = useState(null); // the Wrapped being played, or null
  // close whichever sheet asked for it first: two modals changing at once can leave the screen stuck on Android
  const openWrapped = useCallback((y) => { setStatsOpen(false); setDevOpen(false); setSettings(false); setTimeout(() => setWrappedYear(y), 350); }, []);
  useEffect(() => { readJson(DEV_FILE).then((d) => { if (d && d.on) setDevOn(true); }).catch(() => {}); return () => clearTimeout(devTimer.current); }, []);
  const saveDev = (on) => { setDevOn(on); writeAtomic(DEV_FILE, JSON.stringify({ on })).catch(() => {}); };
  const tapVersion = () => {
    if (devOn) return;
    clearTimeout(devTimer.current);
    if (devLeft <= 1) { saveDev(true); setDevLeft(DEV_TAPS); return; }
    setDevLeft(devLeft - 1);
    devTimer.current = setTimeout(() => setDevLeft(DEV_TAPS), 2000); // the taps have to come one after another
  };
  const [statsOpen, setStatsOpen] = useState(false);
  const [lyricsFor, setLyricsFor] = useState(null); // the song whose lyrics are open
  const closeLyrics = useCallback(() => setLyricsFor(null), []);
  const closeStats = useCallback(() => setStatsOpen(false), []);
  const [autoSync, setAutoSync] = useState(true);
  const [onlineLyrics, setOnlineLyrics] = useState(true); // look up missing lyrics online (sends title + artist to lrclib.net)
  const [folders, setFolders] = useState([]);
  const [removed, setRemoved] = useState([]);
  const [playlists, setPlaylists] = useState([]); // [{ id, name, uris: [track uri, ...] }]
  const [sheet, setSheet] = useState(null);       // long-press action sheet (song or playlist)
  const [moving, setMoving] = useState(null);    // reorder mode, every row then shows a drag handle: { plId } songs of a playlist, { key } a saved order, { playlists } the playlist list, {} the main library
  const [order, setOrder] = useState({});         // drag order of folder / artist / album lists, their songs, and favorites: { key: [ids] }
  const [picker, setPicker] = useState(null);     // "add to playlist" picker: { uri }
  const [nameDlg, setNameDlg] = useState(null);   // create / rename playlist dialog
  const [nameText, setNameText] = useState('');
  const active = useActiveTrack();
  const ps = usePlaybackState();
  const playing = ps.state === State.Playing;
  const index = useMemo(() => (active ? tracks.findIndex((x) => x.uri === active.id) : -1), [tracks, active && active.id]);
  const st = useRef({});
  st.current = { order, onlineLyrics, autoSync, sort, folders, removed, playlists, tracks, index, shuffle, repeat, rate, playing, active };
  // stable handlers for the memoised rows
  const act = useRef({});
  const onPlay = useCallback((i) => act.current.playAt(i), []);
  const onMoreSong = useCallback((i, plId) => setSheet({ type: 'song', i, plId: plId || null }), []);
  const onMoreGroup = useCallback((item) => setSheet(item.isPlaylist ? { type: 'playlist', id: item.id } : { type: 'group', item }), []);
  const openGroup = useCallback((item, gt) => setGroup(item.isFolder ? { type: 'folder', dir: item.fkey, name: item.gkey } : item.isPlaylist ? { type: 'playlist', id: item.id } : { type: gt, name: item.gkey }), []);
  const scale = useVal(0.88);
  const listRef = useRef(null);
  const [upd, setUpd] = useState(null);
  const [updMsg, setUpdMsg] = useState('');
  useEffect(() => {
    const t = setTimeout(() => { checkForUpdate().then((u) => { if (u && u.available) setUpd(u); }).catch(() => {}); }, 3000);
    return () => clearTimeout(t);
  }, []);
  const checkNow = async () => {
    setUpdMsg('Checking…');
    try {
      const u = await checkForUpdate();
      if (u.available) { setUpdMsg(''); setSettings(false); setTimeout(() => setUpd(u), 300); }
      else setUpdMsg(u.none ? (u.status === 404 ? `GitHub can't see ${REPO} (private or wrong name?)` : 'No releases yet') : u.version && !u.url ? (Platform.OS === 'web' ? 'No Linux build attached' : 'No APK attached') : 'Up to date ✓');
    } catch (e) { setUpdMsg(e && e.message ? `Check failed: ${e.message}` : 'Check failed'); }
  };
  const sleepTimer = useRef(null);
  const queued = useRef(new Set()); // uris added with "Play next" that haven't played yet
  const playedFromQueue = useRef(new Set());
  const queueJob = useRef(Promise.resolve());
  const editQueue = (fn) => (queueJob.current = queueJob.current.then(fn).catch(() => {})); // queue changes run one at a time
  const queueOrder = useRef(null); // uris of the list the queue was built from, in its own order (what turning Shuffle off goes back to)

  const lastSaved = useRef(null);
  const lastJson = useRef('');
  const save = () => {
    const c = st.current;
    const json = JSON.stringify({ tracks: c.tracks, last: c.active ? c.active.id : (lastSaved.current || null), shuffle: c.shuffle, repeat: c.repeat, rate: c.rate, folders: c.folders, removed: c.removed, playlists: c.playlists, autoSync: c.autoSync, onlineLyrics: c.onlineLyrics, sort: c.sort, order: c.order });
    if (json === lastJson.current) return; // nothing changed since the last write
    lastJson.current = json;
    writeAtomic(STORE, json).catch(() => { lastJson.current = ''; });
  };

  const upgradeMeta = async (list) => {
    let patches = {};
    const flushPatches = async () => {
      const cur = patches; patches = {};
      if (!Object.keys(cur).length) return;
      setTracks((p) => p.map((x) => (cur[x.uri] ? { ...x, ...cur[x.uri] } : x)));
      try {
        const q = await TrackPlayer.getQueue();
        for (let i = 0; i < q.length; i++) {
          const pt = cur[q[i].id];
          if (pt && pt.name !== undefined) await TrackPlayer.updateMetadataForTrack(i, { title: pt.name, artist: pt.artist || 'Unknown artist', album: pt.album, artwork: pt.cover });
        }
      } catch (e) {}
    };
    let n = 0;
    for (const x of list) {
      if (x.metaTried && x.lyrTried && x.yearTried) continue;
      const id = x.uri.split('/').pop().replace(/\.[^.]+$/, '');
      // songs whose tags were read by an older version only get a one-time look for lyrics; their title, artist and cover stay as they are
      const had = !!x.metaTried;
      const m = await readMeta(x.uri, id, { noCover: had, noLyrics: had && !!x.lyrTried }); // never overwrite lyrics already saved
      patches[x.uri] = had
        ? { lyrTried: true, yearTried: true, year: m.year, ...(m.lyrics ? { lyrics: m.lyrics } : {}) }
        : { metaTried: true, lyrTried: true, yearTried: true, year: m.year, name: m.title || x.name, artist: m.artist || x.artist, album: m.album || x.album, cover: m.cover || x.cover, ...(m.lyrics ? { lyrics: m.lyrics } : {}) };
      await new Promise((r) => setTimeout(r, 40)); // breathe: keep the UI responsive while tags are read
      if (++n % 25 === 0) await flushPatches();
    }
    await flushPatches();
  };

  const loadQueue = async (list, startUri, o = {}) => {
    const sh = o.sh !== undefined ? o.sh : st.current.shuffle;
    const first = list.find((x) => x.uri === startUri);
    const q = sh && first ? [first, ...shuffleArr(list.filter((x) => x.uri !== startUri))] : list;
    queueOrder.current = list.map((x) => x.uri);
    // songs waiting in the queue stay next in line when another song or list is started
    let waiting = [];
    try {
      const cq = await TrackPlayer.getQueue();
      const ci = await TrackPlayer.getActiveTrackIndex();
      waiting = cq.filter((x, k) => k > ci && x.id !== startUri && queued.current.has(x.id));
    } catch (e) {}
    queued.current.delete(startUri);
    if (!sh && !o.pos && !waiting.length) {
      // same list already queued in the same order: just jump to the song instead of rebuilding the whole queue
      try {
        const cq = await TrackPlayer.getQueue();
        if (cq.length === list.length && list.every((x, k) => cq[k].id === x.uri)) {
          const at = list.findIndex((x) => x.uri === startUri);
          if (at >= 0) { await TrackPlayer.skip(at); if (o.play) await TrackPlayer.play(); return; }
        }
      } catch (e) {}
    }
    suspendResume(true);
    try {
      await TrackPlayer.reset();
      const held = new Set(waiting.map((x) => x.id));
      const rest = q.filter((x) => !held.has(x.uri));
      await TrackPlayer.add(rest.map(toRn));
      const at = Math.max(0, rest.findIndex((x) => x.uri === startUri));
      if (at) await TrackPlayer.skip(at);
      if (waiting.length) await TrackPlayer.add(waiting, at + 1);
      if (o.pos) await restorePosition(startUri, o.pos); // waits for the file to load and checks the seek really landed
      if (o.play) await TrackPlayer.play();
    } finally { suspendResume(false); }
  };

  const initP = useRef(Promise.resolve()); // resolves once the last song and position are restored; play/skip taps wait for it
  useEffect(() => {
    initP.current = (async () => {
      try {
        if (Platform.OS === 'android' && Platform.Version >= 33) PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS').catch(() => {});
        await setupPlayer();
      } catch (e) { setMsg('Player setup failed: ' + (e && e.message)); }
      try {
        await FileSystem.makeDirectoryAsync(DIR, { intermediates: true });
        const d = (await readJson(STORE)) || {};
        const all = (Array.isArray(d.tracks) ? d.tracks : []).filter((x) => x && typeof x.uri === 'string'); // a damaged entry must not make the whole load fail: the app would then start empty and save that empty library over the real one
        // one directory listing answers "does the file exist" for nearly every song; only the misses are checked individually
        let names = null;
        try { names = new Set(await FileSystem.readDirectoryAsync(DIR)); } catch (e) {}
        const keep = new Array(all.length).fill(true);
        const pending = [];
        all.forEach((x, i) => { if (!(names && x && typeof x.uri === 'string' && x.uri.startsWith(DIR) && names.has(x.uri.slice(DIR.length)))) pending.push(i); });
        for (let j = 0; j < pending.length; j += 50) {
          const idx = pending.slice(j, j + 50);
          const ex = await Promise.all(idx.map((i) => FileSystem.getInfoAsync(all[i].uri).then((r) => r.exists, () => true)));
          idx.forEach((i, k) => { keep[i] = ex[k]; });
        }
        const present = all.filter((_, i) => keep[i]);
        // Clean up duplicates a library may already contain (from older versions).
        const dd = dedupeTracks(present);
        const ok = dd.tracks;
        const mapU = (u) => (u && dd.uriMap[u]) || u;
        dd.dropped.forEach((t) => { FileSystem.deleteAsync(t.uri, { idempotent: true }).catch(() => {}); if (t.cover && !ok.some((x) => x.cover === t.cover)) FileSystem.deleteAsync(t.cover, { idempotent: true }).catch(() => {}); if (t.lyrics) FileSystem.deleteAsync(t.lyrics, { idempotent: true }).catch(() => {}); });
        setTracks(ok); setShuffle(!!d.shuffle); setRepeat(d.repeat || 'off'); setRate(d.rate || 1); setFolders(d.folders || []); setRemoved(d.removed || []);
        { const have = new Set(ok.map((x) => x.uri)); setPlaylists((d.playlists || []).map((pl) => ({ ...pl, uris: [...new Set((pl.uris || []).map(mapU))].filter((u) => have.has(u)) }))); }
        setOrder(Object.fromEntries(Object.entries(d.order || {}).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.map(mapU)])));
        setAutoSync(d.autoSync !== false); setOnlineLyrics(d.onlineLyrics !== false); setSort(d.sort || (d.az ? 'title' : 'custom')); // older versions only had A–Z
        lastSaved.current = mapU(d.last) || null;
        const q = await TrackPlayer.getQueue();
        const r = await readResume();
        const lastId = r && ok.some((x) => x.uri === mapU(r.id)) ? mapU(r.id) : mapU(d.last);
        let at = r && mapU(r.id) === lastId ? r.pos || 0 : d.pos || 0;
        if (r && mapU(r.id) === lastId && r.dur && at > r.dur - 3000) at = 0; // it had basically finished
        // always have a (paused) track loaded so the media notification is visible even when nothing is playing
        const startId = lastId && ok.some((x) => x.uri === lastId) ? lastId : (ok[0] && ok[0].uri);
        if (!q.length && startId) await loadQueue(ok, startId, { play: false, pos: startId === lastId ? at : 0, sh: !!d.shuffle });
        upgradeMeta(ok);
      } catch (e) {}
      setReady(true);
    })();
    return () => clearTimeout(sleepTimer.current);
  }, []);
  // the (potentially big) library file is only written shortly after something actually changed, never on a timer
  const saveT = useRef(null);
  useEffect(() => {
    if (!ready) return;
    clearTimeout(saveT.current);
    saveT.current = setTimeout(save, 1500);
    return () => clearTimeout(saveT.current);
  }, [tracks, shuffle, repeat, rate, ready, folders, removed, playlists, autoSync, onlineLyrics, sort, order]);
  useEffect(() => { if (!ready) return; const id = setInterval(() => saveResume(), 5000); return () => clearInterval(id); }, [ready]);
  useEffect(() => {
    if (!ready) return;
    const sub = AppState.addEventListener('change', (x) => { if (x !== 'active') { save(); saveResume(true); saveStatsNow().catch(() => {}).then(() => autoBackup(false)); } });
    return () => sub.remove();
  }, [ready]);
  useEffect(() => { if (ready && !playing) saveResume(true); }, [playing, ready]);
  // from December 25 to January 3, Wrapped opens by itself once, when the app is opened or brought back
  useEffect(() => {
    if (!ready) return;
    const check = () => wrappedDue().then((y) => { if (y != null) { markWrappedSeen(y); openWrapped(y); } }).catch(() => {});
    check();
    const sub = AppState.addEventListener('change', (x) => { if (x === 'active') check(); });
    return () => sub.remove();
  }, [ready]);
  useEffect(() => {
    if (!ready) return;
    TrackPlayer.setRepeatMode(REPEAT[repeat]).catch(() => {});
    TrackPlayer.setRate(rate).catch(() => {});
  }, [repeat, rate, ready]);
  useEffect(() => { Animated.spring(scale, { toValue: playing ? 1 : 0.88, useNativeDriver: true, friction: 6 }).start(); }, [playing]);
  useTrackPlayerEvents([Event.PlaybackError], () => flash("Couldn't play this file"));
  useTrackPlayerEvents([Event.PlaybackActiveTrackChanged], (e) => { if (e.track && queued.current.delete(e.track.id)) playedFromQueue.current.add(e.track.id); }); // it has had its turn


  const playAt = async (i) => {
    await initP.current; // never race the startup restore, which rebuilds the queue
    const t = st.current.tracks[i];
    if (!t) return;
    const sh = st.current.shown;
    const list = sh && sh.some((x) => x.uri === t.uri) ? sh : st.current.tracks;
    setMsg('');
    try { await loadQueue(list, t.uri, { play: true }); } catch (e) { setMsg("Couldn't play this file"); }
  };
  const toggle = async () => {
    try {
      await initP.current; // if the last song is still being restored, wait for it instead of starting the first song of the list
      if (!(await TrackPlayer.getActiveTrack())) { if (st.current.tracks.length) await playAt(0); return; }
      const state = (await TrackPlayer.getPlaybackState()).state; // read live: the closed-over value may predate the restore
      state === State.Playing ? await TrackPlayer.pause() : await TrackPlayer.play();
    } catch (e) {}
  };
  const next = () => initP.current.then(() => TrackPlayer.skipToNext()).catch(() => TrackPlayer.skip(0).then(() => TrackPlayer.play()).catch(() => {}));
  const prev = async () => {
    await initP.current;
    const pr = await TrackPlayer.getProgress().catch(() => null);
    if (pr && pr.position > 3) { await TrackPlayer.seekTo(0); saveResume(true); return; } // save once the seek landed, like the lock-screen button does
    try { await TrackPlayer.skipToPrevious(); } catch (e) {
      try { const q = await TrackPlayer.getQueue(); await TrackPlayer.skip(q.length - 1); await TrackPlayer.play(); } catch (e2) {}
    }
  };
  const seekBy = async (ms) => {
    try {
      const { position, duration } = await TrackPlayer.getProgress();
      if (duration) { await TrackPlayer.seekTo(Math.max(0, Math.min(duration - 0.5, position + ms / 1000))); saveResume(true); }
    } catch (e) {}
  };
  const applyShuffle = (on) => editQueue(async () => {
    try {
      const ci = await TrackPlayer.getActiveTrackIndex();
      if (ci == null) return;
      const q = await TrackPlayer.getQueue();
      const waiting = q.slice(ci + 1).filter((x) => queued.current.has(x.id)); // these keep their place and order
      const queuedNow = playedFromQueue.current; // a song played from the queue doesn't say where we are in the list
      if (on) {
        await TrackPlayer.removeUpcomingTracks();
        await TrackPlayer.add([...waiting, ...shuffleArr(q.slice(ci + 1).filter((x) => !queued.current.has(x.id)))]);
        return;
      }
      // Un-shuffling restores the order of the list that was queued (A–Z, a playlist, a filtered view), not the library order.
      // The whole queue is put back around the current song, which keeps playing, so the song after it in the list comes next.
      const order = queueOrder.current || st.current.tracks.map((x) => x.uri);
      const rank = new Map(order.map((u, i) => [u, i]));
      // where we are in the list: the current song, or the last one before it that is in the list
      let k = ci;
      while (k >= 0 && (!rank.has(q[k].id) || queuedNow.has(q[k].id))) k--;
      const here = k >= 0 ? rank.get(q[k].id) : -1;
      const listed = q.filter((x, i) => i !== ci && rank.has(x.id) && !waiting.includes(x)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
      // songs from outside the list (added with "Play next") stay on the side of the current song they were on
      const before = [...q.slice(0, ci).filter((x) => !rank.has(x.id)), ...listed.filter((x) => rank.get(x.id) <= here)];
      const after = [...waiting, ...q.slice(ci + 1).filter((x) => !rank.has(x.id) && !waiting.includes(x)), ...listed.filter((x) => rank.get(x.id) > here)];
      await TrackPlayer.removeUpcomingTracks();
      if (ci > 0) await TrackPlayer.remove([...Array(ci).keys()]);
      if (before.length) await TrackPlayer.add(before, 0);
      if (after.length) await TrackPlayer.add(after);
    } catch (e) {}
  });
  const cycleRate = () => setRate(RATES[(RATES.indexOf(rate) + 1) % RATES.length]);
  const cycleSleep = () => {
    const n = SLEEPS[(SLEEPS.indexOf(sleep) + 1) % SLEEPS.length];
    setSleep(n); clearTimeout(sleepTimer.current);
    if (n) sleepTimer.current = setTimeout(() => { TrackPlayer.pause().catch(() => {}); setSleep(0); }, n * 60000);
  };
  const toggleFav = useCallback((i) => setTracks((p) => p.map((x, k) => (k === i ? { ...x, fav: !x.fav } : x))), []);
  act.current.playAt = playAt;
  const flashT = useRef(null);
  const flash = (m) => { setMsg(m); clearTimeout(flashT.current); flashT.current = setTimeout(() => setMsg(''), 2500); };

  /* ----- playlists ----- */
  const toggleInPlaylist = (id, uri) => {
    const pl = st.current.playlists.find((x) => x.id === id);
    if (!pl) return;
    const has = pl.uris.includes(uri);
    setPlaylists((p) => p.map((x) => (x.id === id ? { ...x, uris: has ? x.uris.filter((u) => u !== uri) : [...x.uris, uri] } : x)));
    flash(has ? `Removed from "${pl.name}"` : `Added to "${pl.name}"`);
  };
  /* ----- reorder: drag any song by its handle (like Spotify); the list scrolls by itself near the screen edges ----- */
  const placeItem = (arr, key, to, keyFn) => {
    const from = arr.findIndex((x) => keyFn(x) === key);
    if (from < 0 || to < 0 || to >= arr.length || to === from) return arr;
    const r = [...arr];
    const [it] = r.splice(from, 1);
    r.splice(to, 0, it);
    return r;
  };
  const movingRef = useRef(null); movingRef.current = moving;
  const [dragUri, setDragUri] = useState(null);
  dragFlag.uri = dragUri;
  const dragY = useRef(new Animated.Value(0)).current;
  const dragRef = useRef(null);        // { uri, from, cur, scroll0, dy, moveY, timer }
  const scrollY = useRef(0), contentH = useRef(0), listH = useRef(0), rowH = useRef(70), shownLen = useRef(0), rowIds = useRef([]);
  const winH = useWindowDimensions().height;
  const winHRef = useRef(winH); winHRef.current = winH;
  const dragMove = (uri, to) => {
    const mv = movingRef.current;
    if (!mv) return;
    if (mv.playlists) setPlaylists((p) => placeItem(p, uri, to, (x) => 'g:' + x.name));
    else if (mv.key) setOrder((p) => {
      const ids = applyOrder(rowIds.current, p[mv.key], (x) => x); // the rows on screen, in the latest saved order
      return { ...p, [mv.key]: placeItem(ids, uri, to, (x) => x) };
    });
    else if (mv.plId) setPlaylists((p) => p.map((x) => (x.id === mv.plId ? { ...x, uris: placeItem(x.uris, uri, to, (u) => u) } : x)));
    else setTracks((p) => placeItem(p, uri, to, (x) => x.uri));
  };
  const dragUpdate = () => {
    const d = dragRef.current;
    if (!d) return;
    const total = d.dy + (scrollY.current - d.scroll0); // finger travel plus how far the list scrolled meanwhile
    const to = Math.max(0, Math.min(shownLen.current - 1, d.from + Math.round(total / rowH.current)));
    if (to !== d.cur) { d.cur = to; dragMove(d.uri, to); Vibration.vibrate(6); }
    dragY.setValue(total - (d.cur - d.from) * rowH.current); // the row itself has already moved to d.cur, so only the remainder is a visual offset
  };
  const edgeStep = () => {
    const d = dragRef.current;
    if (!d) return 0;
    const top = 150, bot = winHRef.current - 190;
    if (d.moveY < top) return -Math.min(24, (top - d.moveY) / 6 + 2);
    if (d.moveY > bot) return Math.min(24, (d.moveY - bot) / 6 + 2);
    return 0;
  };
  const stopScroll = () => { const d = dragRef.current; if (d && d.timer) { clearInterval(d.timer); d.timer = null; } };
  const scrollTick = () => {
    const step = edgeStep();
    if (!step) { stopScroll(); return; }
    const next = Math.max(0, Math.min(Math.max(0, contentH.current - listH.current), scrollY.current + step));
    if (next !== scrollY.current) {
      scrollY.current = next;
      if (listRef.current) listRef.current.scrollToOffset({ offset: next, animated: false });
      dragUpdate();
    }
  };
  const onDragStart = useCallback((uri, pos) => {
    stopScroll();
    dragRef.current = { uri, from: pos, cur: pos, scroll0: scrollY.current, dy: 0, moveY: 0, timer: null };
    dragY.setValue(0);
    setDragUri(uri);
    Vibration.vibrate(8);
  }, []);
  const onDragMove = useCallback((dy, moveY) => {
    const d = dragRef.current;
    if (!d) return;
    d.dy = dy; d.moveY = moveY;
    dragUpdate();
    if (edgeStep() && !d.timer) d.timer = setInterval(scrollTick, 16);
  }, []);
  const onDragEnd = useCallback(() => {
    stopScroll();
    dragRef.current = null;
    dragY.setValue(0);
    setDragUri(null);
  }, []);
  const onRowLayout = useCallback((e) => { const h = e.nativeEvent.layout.height; if (h > 20) rowH.current = h; }, []);
  const openNewPlaylist = (uri) => { setNameText(''); setNameDlg({ mode: 'new', uri }); };
  const submitName = () => {
    const name = nameText.trim();
    if (!name || !nameDlg) return;
    const d = nameDlg;
    if (st.current.playlists.some((x) => x.id !== d.id && x.name.trim().toLowerCase() === name.toLowerCase())) { flash(`A playlist named "${name}" already exists`); return; }
    setNameDlg(null);
    if (d.mode === 'rename') setPlaylists((p) => p.map((x) => (x.id === d.id ? { ...x, name } : x)));
    else {
      setPlaylists((p) => [...p, { id: 'pl_' + Date.now(), name, uris: d.uri ? [d.uri] : [] }]);
      if (d.uri) flash(`Added to "${name}"`);
    }
  };
  const deletePlaylist = (pl) => Alert.alert('Delete playlist?', `"${pl.name}" will be deleted. Your songs are not touched.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => { setPlaylists((p) => p.filter((x) => x.id !== pl.id)); setGroup((g) => (g && g.type === 'playlist' && g.id === pl.id ? null : g)); } },
  ]);
  const playPlaylist = async (pl) => {
    const list = pl.uris.map((u) => st.current.tracks.find((x) => x.uri === u)).filter(Boolean);
    if (!list.length) { flash('This playlist is empty'); return; }
    try { await loadQueue(list, list[0].uri, { play: true }); } catch (e) { setMsg("Couldn't play this playlist"); }
  };
  // Play everything in the open folder (what is shown, so the search box still filters it). shuf = start at a random song, shuffled.
  const playFolder = async (list, shuf) => {
    if (!list.length) { flash('No songs in this folder'); return; }
    try {
      if (shuf) setShuffle(true);
      const start = shuf ? list[Math.floor(Math.random() * list.length)] : list[0];
      await loadQueue(list, start.uri, { play: true, ...(shuf ? { sh: true } : {}) });
    } catch (e) { setMsg("Couldn't play this folder"); }
  };
  // "Play next" lines songs up: they play after the current one, in the order they were added.
  const playNext = (i) => editQueue(async () => {
    const t = st.current.tracks[i];
    if (!t) return;
    if (!st.current.active) { await playAt(i); return; }
    if (st.current.active.id === t.uri) { flash('Already playing'); return; }
    try {
      const q = await TrackPlayer.getQueue();
      const qi = q.findIndex((x) => x.id === t.uri);
      if (qi >= 0) await TrackPlayer.remove(qi);
      const rest = await TrackPlayer.getQueue();
      const ci = await TrackPlayer.getActiveTrackIndex();
      queued.current.delete(t.uri);
      let at = (ci == null ? -1 : ci) + 1;
      while (at < rest.length && queued.current.has(rest[at].id)) at++; // behind the ones already waiting
      await TrackPlayer.add(toRn(t), at);
      queued.current.add(t.uri);
      flash(`Added to queue: ${t.name}`);
    } catch (e) { flash("Couldn't queue that song"); }
  });
  // Tapping a song in the queue view plays it now. Songs still waiting in the queue stay next in line.
  const playFromQueue = (id) => editQueue(async () => {
    const q = await TrackPlayer.getQueue();
    const ci = await TrackPlayer.getActiveTrackIndex();
    const waiting = q.map((x, k) => k).filter((k) => k > ci && q[k].id !== id && queued.current.has(q[k].id));
    if (waiting.length) await TrackPlayer.remove(waiting);
    const at = (await TrackPlayer.getQueue()).findIndex((x) => x.id === id);
    if (at >= 0) { if (queued.current.delete(id)) playedFromQueue.current.add(id); await TrackPlayer.skip(at); }
    if (waiting.length) await TrackPlayer.add(waiting.map((k) => q[k]), (await TrackPlayer.getActiveTrackIndex()) + 1);
    await TrackPlayer.play();
  });
  const removeFromQueue = (id) => editQueue(async () => {
    const at = (await TrackPlayer.getQueue()).findIndex((x) => x.id === id);
    if (at >= 0 && at !== (await TrackPlayer.getActiveTrackIndex())) await TrackPlayer.remove(at);
    queued.current.delete(id);
  });
  const clearQueue = () => editQueue(async () => {
    const q = await TrackPlayer.getQueue();
    const ci = await TrackPlayer.getActiveTrackIndex();
    const waiting = q.map((x, k) => k).filter((k) => k > ci && queued.current.has(q[k].id));
    if (waiting.length) await TrackPlayer.remove(waiting);
    queued.current.clear();
  });


  /* ----- lyrics from the internet (only for songs whose tags have none) ----- */
  const lyrBusy = useRef(false);
  const lyrBackoff = useRef(0);
  // Looks one song up. On a definite answer (found / nothing / instrumental) the song is marked as looked up, so it isn't asked again
  // for a month; on a network problem nothing is marked and { status: 'error' } comes back.
  // upgrade = true: the song already has plain lyrics; look only for a timed version and swap it in if one exists.
  const lookupLyrics = async (t, upgrade) => {
    const r = await findLyricsOnline({ name: t.name, artist: t.artist, album: t.album, duration: t.d });
    if (r.status === 'error') return r;
    if (upgrade) {
      const ok = r.status === 'found' && isSynced(r.text);
      const patch = { lyrSyncTried: true };
      if (ok) {
        if (!st.current.tracks.some((x) => x.uri === t.uri)) return { status: 'none' };
        const lu = t.lyrics || `${DIR}${t.uri.split('/').pop().replace(/\.[^.]+$/, '')}.lyr`;
        try { await FileSystem.writeAsStringAsync(lu, r.text); } catch (e) { return { status: 'error' }; }
        patch.lyrics = lu; patch.lyrSrc = 'online';
      }
      setTracks((p) => p.map((x) => (x.uri === t.uri ? { ...x, ...patch } : x)));
      return ok ? r : { status: 'none' };
    }
    const patch = { lyrOnline: Date.now() };
    if (r.status === 'found') {
      if (!st.current.tracks.some((x) => x.uri === t.uri)) return { status: 'none' }; // removed while searching
      const lu = `${DIR}${t.uri.split('/').pop().replace(/\.[^.]+$/, '')}.lyr`;
      try { await FileSystem.writeAsStringAsync(lu, r.text); } catch (e) { return { status: 'error' }; }
      patch.lyrics = lu; patch.lyrSrc = 'online';
    }
    setTracks((p) => p.map((x) => (x.uri === t.uri ? { ...x, ...patch } : x)));
    return r;
  };
  // Background pass: one song at a time, politely spaced, the playing song first. Stops when offline (tries again later).
  const scanLyrics = async () => {
    if (lyrBusy.current) return;
    lyrBusy.current = true;
    const doneUris = new Set();
    try {
      for (let n = 0; n < 1000; n++) {
        const c = st.current;
        if (!c.onlineLyrics || AppState.currentState !== 'active' || Date.now() < lyrBackoff.current) break;
        const now = Date.now();
        const todo = c.tracks.filter((t) => t.lyrTried && !t.lyrics && t.name && !doneUris.has(t.uri) && (!t.lyrOnline || now - t.lyrOnline > LYR_RETRY));
        if (!todo.length) break;
        const t = (c.active && todo.find((x) => x.uri === c.active.id)) || todo[0];
        doneUris.add(t.uri);
        const r = await lookupLyrics(t);
        if (r.status === 'error') { lyrBackoff.current = Date.now() + 10 * 60000; break; }
        await new Promise((res) => setTimeout(res, 1200));
      }
    } finally { lyrBusy.current = false; }
  };
  const scanRef = useRef(); scanRef.current = scanLyrics;
  const lyrPending = useMemo(() => { const now = Date.now(); return tracks.reduce((n, t) => n + (t.lyrTried && !t.lyrics && t.name && (!t.lyrOnline || now - t.lyrOnline > LYR_RETRY) ? 1 : 0), 0); }, [tracks]);
  useEffect(() => { if (ready && onlineLyrics && lyrPending) scanRef.current(); }, [ready, onlineLyrics, lyrPending]);
  useEffect(() => {
    if (!ready) return;
    const id = setInterval(() => scanRef.current(), 600000);
    const sub = AppState.addEventListener('change', (x) => { if (x === 'active') scanRef.current(); });
    return () => { clearInterval(id); sub.remove(); };
  }, [ready]);

  const AUDIO = /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|wma|amr|mka)$/i;
  // Files that are certainly not folders. A folder can have a dot in its name ("Vol.10", "Best of.2020"), so "has an extension" alone can't tell.
  const FILE_EXT = /\.(jpe?g|png|gif|webp|bmp|heic|txt|nfo|log|m3u8?|pls|cue|lrc|pdf|db|ini|json|xml|html?|url|sfv|md5|tmp|zip|rar|7z|mp4|mkv|avi|mov|apk|docx?)$/i;
  const syncing = useRef(false);

  // Imports are queued one at a time, so a folder auto-sync and a manual "add" can never run
  // together and both add the same song. Each import also checks the library as it is right now.
  const importLock = useRef(Promise.resolve());
  const importSeq = useRef(0);
  const importing = useRef(0); // imports queued or running; folder auto-sync stays out of the way while this is above 0
  const lastSyncEnd = useRef(0);
  const importAssets = (assets, silent) => {
    importing.current++;
    const go = () => doImport(assets, silent);
    const run = importLock.current.then(go, go);
    importLock.current = run.catch(() => {});
    const done = () => { importing.current--; lastSyncEnd.current = Date.now(); };
    run.then(done, done);
    return run;
  };
  const doImport = async (assets, silent) => {
    if (!silent) setMsg('Importing…');
    const seen = makeSeen(st.current.tracks);
    const added = [];
    let failed = 0;
    for (const a of assets) {
      const key = makeKey(a.name, a.size);
      if (seen.has(key, a.uri)) continue; // already in the library, or twice in this batch
      seen.add(key, a.uri);
      const ext = (a.name.match(/\.(\w+)$/) || [0, 'mp3'])[1];
      const id = `${Date.now()}_${importSeq.current++}`;
      const uri = `${DIR}${id}.${ext}`;
      try {
        await FileSystem.copyAsync({ from: a.uri, to: uri });
        // The size Android reported while scanning can be missing or off. The copy's real size is reliable, so the
        // same song can never be added twice even when the scan-time key did not match.
        const real = await withTimeout(FileSystem.getInfoAsync(uri), 5000, null);
        const fp = makeKey(a.name, real && real.size);
        if (real && real.size && seen.hasFp(fp)) { await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {}); continue; }
        seen.addFp(fp);
        const m = await readMeta(uri, id);
        added.push({ key, fp, src: a.uri, uri, name: m.title || a.name.replace(/\.[^.]+$/, ''), artist: m.artist, album: m.album, cover: m.cover, lyrics: m.lyrics, year: m.year, fav: false, metaTried: true, lyrTried: true, yearTried: true });
      } catch (e) {
        // a failed copy can leave a partial file behind that no library entry points to: remove it
        FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
        failed++;
      }
    }
    if (!added.length) {
      // tell a failed import (e.g. the phone is out of space) apart from "everything was already in the library"
      if (!silent) { setMsg(failed ? `Couldn't import ${plural(failed, 'song')}. Is the ${Platform.OS === 'web' ? 'disk' : 'phone'} out of space?` : 'Nothing new was added'); setTimeout(() => setMsg(''), failed ? 4000 : 2500); }
      return 0;
    }
    if (silent) { setMsg(`Added ${added.length} new ${added.length === 1 ? 'song' : 'songs'} from your folders`); setTimeout(() => setMsg(''), 3000); }
    else if (failed) { setMsg(`Added ${added.length}, but ${plural(failed, 'song')} couldn't be imported`); setTimeout(() => setMsg(''), 4000); }
    else setMsg('');
    const list = [...st.current.tracks, ...added];
    st.current.tracks = list; // visible to the next queued import straight away
    setTracks((p) => { const have = new Set(p.map((x) => x.uri)); return [...p, ...added.filter((x) => !have.has(x.uri))]; });
    setRemoved((p) => p.filter((u) => !added.some((x) => x.src === u)));
    try {
      if (!(await TrackPlayer.getActiveTrack())) await loadQueue(list, added[0].uri, { play: !silent });
      else {
        const inQueue = new Set((await TrackPlayer.getQueue()).map((x) => x.id));
        // Only extend the queue when it is the whole library. A folder / album / playlist queue must end where that list ends,
        // so new songs (e.g. from auto-sync) are never tacked on after it.
        const wholeLibrary = st.current.tracks.every((x) => inQueue.has(x.uri) || added.some((a) => a.uri === x.uri));
        const fresh = wholeLibrary ? added.filter((x) => !inQueue.has(x.uri)) : [];
        if (fresh.length) { await TrackPlayer.add(fresh.map(toRn)); if (queueOrder.current) queueOrder.current.push(...fresh.map((x) => x.uri)); }
      }
    } catch (e) {}
    return added.length;
  };

  const pickFiles = async () => {
    setMenu(false);
    const res = await DocumentPicker.getDocumentAsync({ type: 'audio/*', multiple: true, copyToCacheDirectory: false });
    if (res.canceled) return;
    await importAssets(res.assets);
  };

  // Android's folder access can hang forever on a slow or odd entry, which used to leave the app stuck on
  // "Scanning folder…". Every call into it gets a time limit and falls back to `fallback` instead.
  const withTimeout = (promise, ms, fallback) => new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });

  // Walk a folder (and its subfolders). Files whose source URI is in `skip` are not touched again.
  const walk = async (dirUri, out, skip, depth = 0, onFound) => {
    const SAF = FileSystem.StorageAccessFramework;
    const items = await withTimeout(SAF.readDirectoryAsync(dirUri), 20000, null);
    if (!items) return;
    const todo = [];
    for (const u of items) {
      const name = safeDecode(u).split(/[\/:]/).pop() || '';
      if (AUDIO.test(name)) {
        if (skip.has(u)) continue;
        const e = { uri: u, name, size: 0 };
        out.push(e); todo.push(e);
        if (onFound) onFound(out.length);
      } else if (depth < 4 && !FILE_EXT.test(name)) {
        await walk(u, out, skip, depth + 1, onFound);
      }
    }
    for (let i = 0; i < todo.length; i += 8) {
      await Promise.all(todo.slice(i, i + 8).map(async (e) => {
        const inf = await withTimeout(FileSystem.getInfoAsync(e.uri), 5000, null);
        e.size = (inf && inf.size) || 0;
      }));
    }
  };
  const knownSrc = () => new Set(st.current.tracks.map((x) => x.src).filter(Boolean));

  // Saved folders: re-scan them and add any new songs automatically.
  const syncFolders = async (force) => {
    const c = st.current;
    if (syncing.current || importing.current > 0 || !c.folders.length || (!force && c.autoSync === false)) return;
    if (!force && Date.now() - lastSyncEnd.current < 60000) return; // never re-scan right after an import (focus changes, timers)
    syncing.current = true;
    try {
      const skip = new Set([...knownSrc(), ...c.removed]);
      const found = [];
      for (const f of c.folders) await walk(f.uri, found, skip);
      if (found.length) await importAssets(found, true);
    } catch (e) {} finally { syncing.current = false; lastSyncEnd.current = Date.now(); }
  };
  const syncRef = useRef(); syncRef.current = syncFolders;
  useEffect(() => {
    if (!ready) return;
    syncRef.current();
    const id = setInterval(() => syncRef.current(), 300000);
    const sub = AppState.addEventListener('change', (x) => { if (x === 'active') syncRef.current(); });
    return () => { clearInterval(id); sub.remove(); };
  }, [ready]);

  const pickFolder = async () => {
    setMenu(false);
    try {
      const perm = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (!perm.granted) return;
      const name = safeDecode(perm.directoryUri).split(/[\/:]/).filter(Boolean).pop() || 'Folder';
      if (!st.current.folders.some((f) => f.uri === perm.directoryUri)) setFolders((p) => [...p, { uri: perm.directoryUri, name }]);
      setMsg('Scanning folder…');
      const found = [];
      // returning from the folder picker also triggers an automatic sync: hold it off so the same folder isn't scanned twice at once
      const owns = !syncing.current;
      if (owns) syncing.current = true;
      // keep auto-sync out until this folder is completely imported (it used to start a second scan of the
      // same folder while the first import was still copying, before any of its songs were saved)
      try {
        await walk(perm.directoryUri, found, knownSrc(), 0, (n) => setMsg(`Scanning folder… ${n} ${n === 1 ? 'song' : 'songs'} found`));
        if (!found.length) { setMsg(`Saved "${name}". New songs added to it will appear automatically`); setTimeout(() => setMsg(''), 3500); return; }
        await importAssets(found);
      } finally { if (owns) { syncing.current = false; lastSyncEnd.current = Date.now(); } }
    } catch (e) { setMsg("Couldn't open that folder"); setTimeout(() => setMsg(''), 2500); }
  };
  const removeFolder = (f) => { setFolders((p) => p.filter((x) => x.uri !== f.uri)); setMsg(`Stopped syncing "${f.name}" (songs kept)`); setTimeout(() => setMsg(''), 2500); };

  /* ----- backup & restore (playlists, favorites, listening stats, preferences) ----- */
  const [ab, setAb] = useState({ lastAt: 0, folderName: '', folderAt: 0, error: '' });
  const [pendingN, setPendingN] = useState(0);
  const pendingRef = useRef(null);
  const refreshAb = async () => { try { setAb(await backupStatus()); } catch (e) {} };

  const makeBackup = async () => {
    const c = st.current;
    return buildBackup({ tracks: c.tracks, playlists: c.playlists, prefs: { repeat: c.repeat, rate: c.rate, autoSync: c.autoSync, sort: c.sort }, stats: await exportStats(), folderNames: c.folders.map((f) => f.name), appVersion: CURRENT });
  };
  const autoBackup = async (force) => {
    try { const r = await runAuto(await makeBackup(), { force }); refreshAb(); return r; } catch (e) { return null; }
  };
  useEffect(() => {
    if (!ready) return;
    refreshAb();
    const t = setTimeout(() => autoBackup(false), 20000); // shortly after start, once the library has settled
    return () => clearTimeout(t);
  }, [ready]);

  // Items from a restore that point at songs not in the library yet. They are kept on disk and filled in
  // automatically as soon as those songs are added, for up to PENDING_MAX_AGE.
  const setPending = (p) => {
    pendingRef.current = p && pendingCount(p) ? p : null;
    setPendingN(pendingRef.current ? pendingCount(pendingRef.current) : 0);
    if (pendingRef.current) writeAtomic(PENDING, JSON.stringify(pendingRef.current)).catch(() => {});
    else FileSystem.deleteAsync(PENDING, { idempotent: true }).catch(() => {});
  };
  useEffect(() => {
    readJson(PENDING).then((d) => {
      if (d && d.kind === 'pending' && Date.now() - (d.createdAt || 0) < PENDING_MAX_AGE) { pendingRef.current = d; setPendingN(pendingCount(d)); }
      else if (d) FileSystem.deleteAsync(PENDING, { idempotent: true }).catch(() => {});
    }).catch(() => {});
  }, []);
  const applyStateFrom = (r) => {
    if (r.favUris) setTracks((p) => p.map((x) => ((!!x.fav) === r.favUris.has(x.uri) ? x : { ...x, fav: r.favUris.has(x.uri) })));
    if (r.playlists) setPlaylists(r.playlists);
  };
  useEffect(() => {
    const p = pendingRef.current;
    if (!ready || !p) return;
    const c = st.current;
    const r = applyBackup(p, c.tracks, { mode: 'merge', parts: { playlists: true, favorites: true, stats: false, prefs: false }, onlyExistingPlaylists: true, current: { favUris: new Set(c.tracks.filter((t) => t.fav).map((t) => t.uri)), playlists: c.playlists } });
    if (!r.added.favorites && !r.added.playlistSongs) return;
    applyStateFrom(r);
    setPending(r.pending);
    flash(`Filled in ${plural(r.added.playlistSongs + r.added.favorites, 'item')} from your backup`);
  }, [tracks.length, ready]);
  const clearPending = () => Alert.alert('Forget waiting songs?', `${plural(pendingN, 'song')} from your backup ${pendingN === 1 ? 'is' : 'are'} still waiting to be filled into your playlists and favorites once added to the library. Forget them?`, [
    { text: 'Keep waiting', style: 'cancel' },
    { text: 'Forget', style: 'destructive', onPress: () => setPending(null) },
  ]);

  // Export: a backup file in a folder you choose.
  const doExport = async () => {
    try {
      const perm = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (!perm.granted) return;
      const b = await makeBackup();
      const name = `mp3-nano-backup-${backupStamp()}`;
      const text = JSON.stringify(b, null, 2);
      const uri = await FileSystem.StorageAccessFramework.createFileAsync(perm.directoryUri, name, 'application/json');
      await FileSystem.writeAsStringAsync(uri, text);
      const back = await FileSystem.readAsStringAsync(uri); // check what was written is complete
      if (back.length !== text.length) throw new Error('verify failed');
      Alert.alert('Backup saved', `${name}.json was saved to the folder you picked and checked.\n\n${plural(b.playlists.length, 'playlist')}, ${plural(b.favorites.length, 'favorite')} and your listening stats are in it.`);
    } catch (e) { flash("Couldn't save the backup"); }
  };
  const exportBackup = () => {
    setSettings(false);
    Alert.alert('Export backup', 'Saves your playlists, favorites, listening stats and preferences to a file. Your songs are not included.\n\nPick a folder to save it in.' + FOLDER_NOTE + '\n\nTip: Settings > Backup > Automatic backups can do this for you.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Choose folder', onPress: () => setTimeout(doExport, 300) },
    ]);
  };

  // Restore: always keeps a copy of the current data first, and can merge instead of replace.
  const performRestore = async (b, mode) => {
    try {
      setMsg('Restoring…');
      const c = st.current;
      try { await snapshotBeforeRestore(await makeBackup()); }
      catch (e) { if (mode === 'replace') { flash("Couldn't save a safety copy first, so nothing was changed"); return; } }
      const r = applyBackup(b, c.tracks, { mode, current: { favUris: new Set(c.tracks.filter((t) => t.fav).map((t) => t.uri)), playlists: c.playlists, stats: await exportStats() } });
      applyStateFrom(r);
      setGroup(null);
      if (r.prefs.repeat) setRepeat(r.prefs.repeat);
      if (r.prefs.rate) setRate(r.prefs.rate);
      if (r.prefs.autoSync !== undefined) setAutoSync(r.prefs.autoSync);
      if (r.prefs.sort) setSort(r.prefs.sort);
      if (r.stats) await importStats(r.stats);
      setPending(r.pending);
      setMsg('');
      const lines = [];
      if (mode === 'merge') lines.push(`Added ${plural(r.added.playlists, 'playlist')}, ${plural(r.added.playlistSongs, 'playlist entry', 'playlist entries')} and ${plural(r.added.favorites, 'favorite')}.`);
      else lines.push(`Restored ${plural(r.playlistCount, 'playlist')} and ${plural(r.favCount, 'favorite')}${r.stats ? ', plus your listening stats and preferences' : ''}.`);
      if (r.matchedByTitle) lines.push(`${plural(r.matchedByTitle, 'song')} had a different file name or size and was matched by title and artist.`);
      if (r.missingSongs) lines.push(`${plural(r.missingSongs, 'song')} from the backup ${r.missingSongs === 1 ? "isn't" : "aren't"} in your library yet. Add them and they'll be filled into your playlists and favorites automatically.`);
      lines.push('What you had before was saved. To undo, go to Settings > Backup > Automatic backups and pick the "Before restore" entry.');
      Alert.alert('Backup restored', lines.join('\n\n'));
      autoBackup(false);
    } catch (e) { setMsg(''); flash("Couldn't restore the backup"); }
  };
  const confirmRestore = (text, source) => {
    const parsed = parseBackup(text);
    if (!parsed.ok) { Alert.alert("Can't restore", parsed.error); return; }
    const b = parsed.backup;
    const d = describeBackup(b);
    const pre = applyBackup(b, st.current.tracks, { mode: 'replace' });
    const when = d.date ? whenLabel(d.date.getTime()) : 'an unknown date';
    const lines = [`${source ? source + ': ' : ''}${when}. ${plural(d.playlists, 'playlist')}, ${plural(d.favorites, 'favorite')}${d.stats ? ', listening stats' : ''}.`,
      'Merge adds this to what you have now. Replace swaps your playlists, favorites, stats and preferences for the backup.'];
    if (pre.missingSongs) lines.push(`${plural(pre.missingSongs, 'song')} in the backup ${pre.missingSongs === 1 ? "isn't" : "aren't"} in your library yet. They will be filled in automatically when you add them.`);
    lines.push('Your current data is saved first, so you can undo.');
    Alert.alert('Restore backup?', lines.join('\n\n'), [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Merge', onPress: () => performRestore(b, 'merge') },
      { text: 'Replace', style: 'destructive', onPress: () => performRestore(b, 'replace') },
    ]);
  };
  const doRestore = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
      if (res.canceled || !res.assets || !res.assets[0]) return;
      const uri = res.assets[0].uri;
      let text = '';
      try { text = await FileSystem.readAsStringAsync(uri); } finally { FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {}); }
      confirmRestore(text, 'Backup from');
    } catch (e) { flash("Couldn't read that file"); }
  };
  const restoreBackup = () => { setSettings(false); setTimeout(doRestore, 300); };
  const restoreSnapshot = async (x) => {
    try { confirmRestore(await readSnapshot(x.name), x.kind === 'pre' ? 'Saved before a restore' : 'Automatic backup from'); }
    catch (e) { flash("Couldn't read that backup"); }
  };

  // Automatic backups sheet.
  const openBackups = async () => {
    setSheet({ type: 'backups', list: [] }); // open straight away, the list fills in a moment later
    refreshAb();
    const list = await listSnapshots();
    setSheet((p) => (p && p.type === 'backups' ? { ...p, list } : p));
  };
  const backupNow = async () => {
    flash('Backing up…');
    const r = await autoBackup(true);
    if (!r) flash("Couldn't back up");
    else if (r.error) flash(r.error);
    else flash(r.folder ? 'Backed up, and saved to your folder' : 'Backed up inside the app');
  };
  const chooseBackupFolder = () => Alert.alert('Backup folder', 'Pick a folder and the app will keep its latest backups there automatically. Unlike the copies inside the app, they survive uninstalling, so this is the one to use for ' + (Platform.OS === 'web' ? 'a new computer' : 'a new phone') + '.' + FOLDER_NOTE, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Choose folder', onPress: async () => {
      try {
        const perm = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
        if (!perm.granted) return;
        const name = safeDecode(perm.directoryUri).split(/[\/:]/).filter(Boolean).pop() || 'Folder';
        await setBackupFolder(perm.directoryUri, name);
        const r = await autoBackup(true);
        flash(r && r.folder ? `Saving backups to "${name}"` : (r && r.error) || "Couldn't write to that folder");
      } catch (e) { flash("Couldn't use that folder"); }
    } },
  ]);
  const stopBackupFolder = async () => { await clearBackupFolder(); refreshAb(); flash('Stopped saving backups to the folder'); };

  const clearAll = () => Alert.alert('Remove all songs?', 'This deletes every song from this app. Your original files are not touched.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove all', style: 'destructive', onPress: async () => {
      const list = st.current.tracks;
      try { await TrackPlayer.reset(); } catch (e) {}
      list.forEach((t) => { FileSystem.deleteAsync(t.uri, { idempotent: true }).catch(() => {}); if (t.cover) FileSystem.deleteAsync(t.cover, { idempotent: true }).catch(() => {}); if (t.lyrics) FileSystem.deleteAsync(t.lyrics, { idempotent: true }).catch(() => {}); });
      setRemoved((p) => [...new Set([...p, ...list.map((t) => t.src).filter(Boolean)])]);
      setPlaylists((p) => p.map((pl) => ({ ...pl, uris: [] })));
      setTracks([]); setGroup(null); setSettings(false);
    } },
  ]);
  const remove = (i) => Alert.alert('Remove song?', tracks[i].name, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: async () => {
      const t = tracks[i];
      try {
        const q = await TrackPlayer.getQueue();
        const qi = q.findIndex((x) => x.id === t.uri);
        if (st.current.active && st.current.active.id === t.uri) {
          // removing the song that is playing: move on to the next one (or the first) instead of killing the whole queue
          if (q.length > 1 && qi >= 0) { await TrackPlayer.skip(qi + 1 < q.length ? qi + 1 : 0); await TrackPlayer.remove(qi); }
          else await TrackPlayer.reset();
        } else if (qi >= 0) await TrackPlayer.remove(qi);
      } catch (e) {}
      if (t.src) setRemoved((p) => (p.includes(t.src) ? p : [...p, t.src]));
      FileSystem.deleteAsync(t.uri, { idempotent: true }).catch(() => {});
      if (t.cover) FileSystem.deleteAsync(t.cover, { idempotent: true }).catch(() => {});
      if (t.lyrics) FileSystem.deleteAsync(t.lyrics, { idempotent: true }).catch(() => {});
      setTracks((p) => p.filter((x) => x.uri !== t.uri));
      setPlaylists((p) => p.map((pl) => ({ ...pl, uris: pl.uris.filter((u) => u !== t.uri) })));
    } },
  ]);

  const cur = tracks[index];
  // songs currently in the library: "Songs played" must not count history of songs that were removed (it could read "12 / 10")
  const libUris = useMemo(() => new Set(tracks.map((x) => x.uri)), [tracks]);
  const dq = useDeferredValue(query); // typing stays instant; the list catches up right behind it
  const q = dq.trim().toLowerCase();
  const gtype = tab === 'albums' ? 'album' : 'artist';
  const grouping = (tab === 'albums' || tab === 'artists' || tab === 'playlists' || tab === 'folders') && !group;
  const inFolder = !!group && group.type === 'folder';
  const inPlaylist = !!group && group.type === 'playlist';
  const plGroup = inPlaylist ? playlists.find((p) => p.id === group.id) : null;
  // where the drag order of the songs on screen is saved (null: the main library or a playlist, which keep their own)
  const songKey = inPlaylist ? null : group ? `${group.type}:${inFolder ? group.dir : group.name.toLowerCase()}` : tab === 'fav' ? 'fav' : null;
  const listKey = `list:${tab}`; // same for the folder / artist / album lists
  const shown = useMemo(() => {
    const matches = (x) => !q || (x.name + ' ' + (x.artist || '')).toLowerCase().includes(q);
    if (inPlaylist) {
      const byUri = new Map(tracks.map((x, i) => [x.uri, { ...x, i }]));
      return plGroup ? sortSongs(plGroup.uris.map((u) => byUri.get(u)).filter(Boolean).filter(matches), sort) : [];
    }
    const gks = (x) => (gtype === 'album' ? [((x.album || '').trim() || 'Unknown album')] : (splitArtists(x.artist).length ? splitArtists(x.artist) : ['Unknown artist'])); // a song with 2 artists belongs to each of them
    let list = tracks.map((x, i) => ({ ...x, i })).filter((x) => (tab !== 'fav' || x.fav)
      && (!group || (inFolder ? dirOf(x.src) === group.dir : gks(x).some((k) => k.toLowerCase() === group.name.toLowerCase()))) && matches(x));
    if (sort !== 'custom') list = sortSongs(list, sort);
    else if (songKey) list = applyOrder(list, order[songKey], (x) => x.uri);
    return list;
  }, [tracks, playlists, tab, group, q, sort, order]);
  const groupsList = useMemo(() => {
    if (!grouping) return [];
    if (tab === 'playlists') {
      const byUri = new Map(tracks.map((x) => [x.uri, x]));
      return sortGroups(playlists.filter((pl) => !q || pl.name.toLowerCase().includes(q)).map((pl) => {
        const ts = pl.uris.map((u) => byUri.get(u)).filter(Boolean);
        return { isGroup: true, isPlaylist: true, id: pl.id, gkey: pl.name, count: ts.length, cover: (ts.find((x) => x.cover) || {}).cover || null, added: addedAt(pl.id) };
      }), sort === 'title' || sort === 'added' ? sort : 'custom');
    }
    const tally = (g, x) => { // what a group row can be sorted by
      g.added = Math.max(g.added || 0, addedAt(x.uri));
      if (x.year) { g.newest = Math.max(g.newest || 0, x.year); g.oldest = Math.min(g.oldest || x.year, x.year); }
      if (!g.by && x.artist) g.by = x.artist;
    };
    if (tab === 'folders') {
      const roots = folders.map((f) => rootOf(f.uri)).filter(Boolean);
      const fm = new Map();
      tracks.forEach((x) => {
        const dir = dirOf(x.src);
        if (!fm.has(dir)) {
          const lb = dirLabel(dir);
          fm.set(dir, { isGroup: true, isFolder: true, fkey: dir, gkey: lb.name, path: lb.path, count: 0, cover: null,
            synced: !!dir && roots.some((r) => dir === r || dir.startsWith(r + '/')) });
        }
        const g = fm.get(dir); tally(g, x); g.count++; if (!g.cover && x.cover) g.cover = x.cover;
      });
      const sorted = [...fm.values()].filter((g) => !q || (g.gkey + ' ' + g.path).toLowerCase().includes(q))
        .sort((a, b) => (a.fkey === '') - (b.fkey === '') || a.gkey.localeCompare(b.gkey) || a.path.localeCompare(b.path));
      return sort === 'custom' ? applyOrder(sorted, order[listKey], keyOf) : sortGroups(sorted, sort);
    }
    const gks = (x) => (gtype === 'album' ? [((x.album || '').trim() || 'Unknown album')] : (splitArtists(x.artist).length ? splitArtists(x.artist) : ['Unknown artist']));
    const m = new Map();
    tracks.forEach((x) => {
      gks(x).forEach((k) => {
        const lk = k.toLowerCase();
        if (!m.has(lk)) m.set(lk, { isGroup: true, gkey: k, count: 0, cover: null, artists: new Set() });
        const g = m.get(lk); tally(g, x); g.count++; if (!g.cover && x.cover) g.cover = x.cover; if (x.artist) g.artists.add(x.artist);
      });
    });
    const sorted = [...m.values()].filter((g) => !q || g.gkey.toLowerCase().includes(q)).sort((a, b) => a.gkey.localeCompare(b.gkey));
    return sort === 'custom' ? applyOrder(sorted, order[listKey], keyOf) : sortGroups(sorted, sort);
  }, [tracks, playlists, folders, tab, grouping, q, sort, order]);
  const rows = grouping ? groupsList : shown;
  shownLen.current = rows.length;
  rowIds.current = rows.map(keyOf);
  st.current.shown = shown;
  // start reorder mode, or say why it can't start (dragging only makes sense on the full, unsorted list)
  const reorder = (mode) => {
    if (q) flash('Clear the search to reorder');
    else if (sort !== 'custom') flash('Set Sort to Custom order to reorder');
    else setMoving(mode);
  };
  const sheetData = () => {
    if (!sheet) return null;
    if (sheet.type === 'backups') {
      const items = [
        { label: 'Back up now', onPress: backupNow },
        ab.folderName ? { label: `Folder: ${ab.folderName}`, value: '›', onPress: chooseBackupFolder } : { label: 'Also save to a folder…', value: '›', onPress: chooseBackupFolder },
      ];
      if (ab.folderName) items.push({ label: 'Stop saving to folder', onPress: stopBackupFolder });
      sheet.list.slice(0, 10).forEach((x) => items.push({ label: x.label, value: x.kind === 'pre' ? 'Before restore' : 'Auto', onPress: () => restoreSnapshot(x) }));
      const sub = ab.error || (ab.lastAt ? `Last backup ${whenLabel(ab.lastAt)}${ab.folderName ? ' · folder on' : (Platform.OS === 'web' ? ' · this computer only' : ' · phone only')}` : 'Tap a backup below to restore it');
      return { title: 'Automatic backups', sub, items };
    }
    if (sheet.type === 'playlist') {
      const pl = playlists.find((x) => x.id === sheet.id);
      if (!pl) return null;
      return { title: pl.name, sub: plural(pl.uris.length, 'song'), items: [
        { label: 'Play', onPress: () => playPlaylist(pl) },
        { label: 'Rename', onPress: () => { setNameText(pl.name); setNameDlg({ mode: 'rename', id: pl.id }); } },
        { label: 'Reorder playlists', onPress: () => reorder({ playlists: true }) },
        { label: 'Delete playlist', danger: true, onPress: () => deletePlaylist(pl) },
      ] };
    }
    if (sheet.type === 'group') {
      const it = sheet.item;
      return { title: it.gkey, sub: plural(it.count, 'song'), items: [
        { label: 'Open', onPress: () => openGroup(it, gtype) },
        { label: 'Reorder', onPress: () => reorder({ key: listKey }) },
      ] };
    }
    const t = tracks[sheet.i];
    if (!t) return null;
    const items = [
      { label: 'Play', onPress: () => playAt(sheet.i) },
      { label: 'Play next', onPress: () => playNext(sheet.i) },
      { label: 'Add to playlist', value: '›', onPress: () => setPicker({ uri: t.uri }) },
    ];
    items.push({ label: 'Lyrics', value: '›', onPress: () => setLyricsFor(t) });
    items.push({ label: 'Reorder', onPress: () => (sheet.plId ? reorder({ plId: sheet.plId }) : reorder(songKey ? { key: songKey } : {})) });
    if (sheet.plId) items.push({ label: 'Remove from this playlist', onPress: () => toggleInPlaylist(sheet.plId, t.uri) });
    items.push({ label: t.fav ? 'Remove from favorites' : 'Add to favorites', onPress: () => toggleFav(sheet.i) });
    items.push({ label: 'Remove from library', danger: true, onPress: () => remove(sheet.i) });
    return { title: t.name, sub: [t.artist, t.album].filter(Boolean).join(' — ') || 'Unknown artist', items };
  };
  const winW = useWindowDimensions().width;
  // only the choices that change something in the list on screen
  const sortChoices = !grouping ? SORTS : SORTS.filter((x) => (tab === 'playlists' ? ['custom', 'title', 'added'] : tab === 'albums' ? ['custom', 'title', 'artist', 'newest', 'oldest', 'added'] : ['custom', 'title', 'newest', 'oldest', 'added']).includes(x.id));
  const art = pal(cur ? cur.name : 'x');
  const accent = art[0];
  // remembers each song's length (shown in the list); reported by the seek bar, which owns the progress ticks
  const onDur = useCallback((d) => {
    const c = st.current;
    const t = c.tracks[c.index];
    if (t && Math.abs((t.d || 0) - d) > 1000) setTracks((p) => p.map((x) => (x.uri === t.uri ? { ...x, d } : x)));
  }, []);
  const rot = useVal(0);
  const enter = useVal(0);
  const [layers, setLayers] = useState(() => [{ k: 0, colors: art, op: new Animated.Value(1) }]);
  const lastCols = useRef(art);
  const layerKey = useRef(0);

  useEffect(() => { Animated.timing(enter, { toValue: 1, duration: 800, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(); }, []);
  useEffect(() => {
    if (lastCols.current === art) return;
    lastCols.current = art;
    const op = new Animated.Value(0);
    const k = ++layerKey.current;
    setLayers((p) => [...p, { k, colors: art, op }]);
    Animated.timing(op, { toValue: 1, duration: 1100, useNativeDriver: true }).start(() => setLayers((p) => p.filter((l) => l.k >= k)));
  }, [art]);
  const spin = () => rot.stopAnimation((v) => {
    Animated.timing(rot, { toValue: 1, duration: (1 - v) * 14000, easing: Easing.linear, useNativeDriver: true }).start(({ finished }) => {
      if (finished) { rot.setValue(0); if (st.current.playing) spin(); }
    });
  });
  useEffect(() => { if (playing && !statsOpen && !lyricsFor && wrappedYear == null) spin(); else rot.stopAnimation(); }, [playing, statsOpen, lyricsFor, wrappedYear]);

  const spinDeg = rot.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const enterStyle = { opacity: enter, transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [28, 0] }) }] };

  const renderItem = useCallback(({ item, index: ri }) => (
    <Enter i={ri}>
      {item.isGroup
        ? <Animated.View onLayout={moving ? onRowLayout : undefined} style={dragUri === keyOf(item) ? { transform: [{ translateY: dragY }] } : null}>
            <GroupRow item={item} gtype={gtype} mv={dragUri === keyOf(item)} ro={!!moving} pos={ri} accent={accent} onOpen={openGroup} onMore={onMoreGroup} onDS={onDragStart} onDM={onDragMove} onDE={onDragEnd} />
          </Animated.View>
        : <Animated.View onLayout={moving ? onRowLayout : undefined} style={dragUri === item.uri ? { transform: [{ translateY: dragY }] } : null}>
            <SongRow item={item} on={item.i === index} eq={item.i === index && playing && !statsOpen && !lyricsFor} mv={!!dragUri && dragUri === item.uri} ro={!!moving} pos={ri} accent={accent} plId={plGroup ? plGroup.id : null} onPlay={onPlay} onMore={onMoreSong} onFav={toggleFav} onDS={onDragStart} onDM={onDragMove} onDE={onDragEnd} />
          </Animated.View>}
    </Enter>
  ), [gtype, index, playing, statsOpen, lyricsFor, accent, plGroup && plGroup.id, !!moving, dragUri]);
  // leaving the list being reordered ends reorder mode
  useEffect(() => { setMoving(null); }, [tab, group, q, sort]);

  return (
    <View style={s.root}>
      <StatusBar style="light" />
      <LinearGradient colors={['#0a0920', '#15113a', '#0a0920']} style={StyleSheet.absoluteFill} />
      {layers.map((l) => <BgLayer key={l.k} colors={l.colors} op={l.op} paused={statsOpen || !!lyricsFor || wrappedYear != null} />)}
      {USE_BLUR && <BlurView pointerEvents="none" intensity={80} tint="dark" experimentalBlurMethod="dimezisBlurView" style={StyleSheet.absoluteFill} />}

      <SafeAreaView style={s.safe}>
        <FlatList
              ref={listRef}
              data={rows}
              keyExtractor={keyOf}
              scrollEnabled={!dragUri}
              scrollEventThrottle={16}
              onScroll={(e) => { scrollY.current = e.nativeEvent.contentOffset.y; }}
              onContentSizeChange={(w, h) => { contentH.current = h; }}
              onLayout={(e) => { listH.current = e.nativeEvent.layout.height; }}
              CellRendererComponent={Cell}
              initialNumToRender={10}
              maxToRenderPerBatch={8}
              windowSize={7}
              updateCellsBatchingPeriod={50}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingBottom: 24 }}
              ListFooterComponent={tracks.length > 0 ? <Text style={s.hint}>{grouping ? 'Long-press a row to reorder' : 'Long-press a song for more options, including reorder'}</Text> : null}
              ListHeaderComponent={<View>
        <View style={s.header}>
          <View style={{ flexShrink: 1 }}>
            <AnimTitle text="MP3 Nano" style={s.title} />
            <Text style={s.sub}>{tracks.length} {tracks.length === 1 ? 'song' : 'songs'}</Text>
          </View>
          <View style={{ flexDirection: 'row', flexShrink: 0, marginLeft: 8 }}>
            <Tap onPress={() => setStatsOpen(true)} scaleTo={0.86} style={{ marginRight: 10 }}>
              <Glass round style={s.addBtn}><BarsIcon /></Glass>
            </Tap>
            <Tap onPress={() => setSettings(true)} scaleTo={0.86} rotate={180} style={{ marginRight: 10 }}>
              <Glass round style={s.addBtn}><Text style={s.gear}>⚙</Text></Glass>
            </Tap>
            <Tap onPress={() => setMenu(true)} scaleTo={0.86} rotate={90}>
              <Glass round style={s.addBtn}><PlusIcon /></Glass>
            </Tap>
          </View>
        </View>

        <Animated.View style={enterStyle}>
          <Glass style={s.card}>
            <Animated.View style={[s.discWrap, { shadowColor: accent, transform: [{ scale }] }]}>
              <Animated.View style={[s.disc, { transform: [{ rotate: spinDeg }] }]}>
                {cur && cur.cover ? <Image resizeMethod="resize" fadeDuration={0} source={{ uri: cur.cover }} style={s.discArt} /> : null}
                {[0.93, 0.8, 0.67, 0.54].map((f) => <View key={f} style={[s.groove, { width: D * f, height: D * f, borderRadius: D }, cur && cur.cover && { borderColor: 'rgba(0,0,0,0.2)' }]} />)}
                {cur && cur.cover ? (
                  <View style={s.spindle}><View style={s.hole} /></View>
                ) : (
                  <LinearGradient colors={art} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.label}>
                    <View style={s.labelDot} />
                    <View style={s.hole} />
                  </LinearGradient>
                )}
              </Animated.View>
              <LinearGradient pointerEvents="none" colors={['rgba(255,255,255,0.22)', 'rgba(255,255,255,0)', 'rgba(255,255,255,0.08)']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.shine} />
            </Animated.View>

            <Swap k={playing ? 1 : cur ? 2 : 3}><Text style={s.kicker}>{(playing ? 'NOW PLAYING' : cur ? 'PAUSED' : 'READY') + (cur ? `  ·  ${index + 1}/${tracks.length}` : '')}</Text></Swap>
            <View style={s.titleRow}>
              <Swap k={cur ? cur.name : ''} style={{ flexShrink: 1 }}><Text style={s.now} numberOfLines={1}>{cur ? cur.name : 'Not playing'}</Text></Swap>
              {cur && <Tap onPress={() => toggleFav(index)} haptic hitSlop={10}><Pop k={cur.fav} from={0.4}><Text style={[s.heart, cur.fav && { color: accent }]}>{cur.fav ? '♥' : '♡'}</Text></Pop></Tap>}
            </View>
            <Swap k={cur ? cur.name : ''}><Text style={s.nowSub}>{msg || (cur ? [cur.artist, cur.album].filter(Boolean).join(' — ') || 'Unknown artist' : 'Add songs to get started')}</Text></Swap>

            <SeekBar art={art} accent={accent} playing={playing} rate={rate} onDur={onDur} />

            <View style={s.ctrls}>
              <Tap onPress={() => seekBy(-15000)} nudge={-9} style={s.sk2}><Text style={s.sk2T}>−15</Text></Tap>
              <Tap onPress={prev} haptic nudge={-12} scaleTo={0.85} style={s.sk}><SkipIcon dir="l" c="#fff" /></Tap>
              <Tap onPress={toggle} haptic scaleTo={0.88} style={[s.play, { shadowColor: accent }]}>
                <PulseRing active={playing} color={accent} />
                <Pop k={playing} from={0.5}>{playing ? <PauseIcon c="#1b1740" /> : <PlayIcon c="#1b1740" />}</Pop>
              </Tap>
              <Tap onPress={() => next(false)} haptic nudge={12} scaleTo={0.85} style={s.sk}><SkipIcon dir="r" c="#fff" /></Tap>
              <Tap onPress={() => seekBy(15000)} nudge={9} style={s.sk2}><Text style={s.sk2T}>+15</Text></Tap>
            </View>

            <View style={s.pills}>
              <Pill on={shuffle} label="Shuffle" onPress={() => { setShuffle(!shuffle); applyShuffle(!shuffle); }} />
              <Pill on={repeat !== 'off'} label={repeat === 'one' ? 'Repeat 1' : repeat === 'all' ? 'Repeat all' : 'Repeat'} onPress={() => setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')} />
              <Pill on={rate !== 1} label={`${rate}x`} onPress={cycleRate} />
              <Pill on={sleep > 0} label={sleep ? `Sleep ${sleep}m` : 'Sleep'} onPress={cycleSleep} />
              {cur ? <Pill on={false} label="Lyrics" onPress={() => setLyricsFor(cur)} /> : null}
              {cur ? <Pill on={false} label="Queue" onPress={() => setQueueOpen(true)} /> : null}
            </View>
          </Glass>
        </Animated.View>

<Animated.View style={enterStyle}>
<TextInput value={query} onChangeText={setQuery} placeholder="Search" placeholderTextColor="rgba(255,255,255,0.4)" style={s.search} />
<View style={s.listPills}>
              <Pill on={tab === 'all'} label="All" onPress={() => { setTab('all'); setGroup(null); }} />
              <Pill on={tab === 'fav'} label="Favorites" onPress={() => { setTab('fav'); setGroup(null); }} />
              <Pill on={tab === 'albums'} label="Albums" onPress={() => { setTab('albums'); setGroup(null); }} />
              <Pill on={tab === 'artists'} label="Artists" onPress={() => { setTab('artists'); setGroup(null); }} />
              <Pill on={tab === 'folders'} label="Folders" onPress={() => { setTab('folders'); setGroup(null); }} />
              <Pill on={tab === 'playlists'} label="Playlists" onPress={() => { setTab('playlists'); setGroup(null); }} />
              <Pill on={sort !== 'custom'} label="Sort ▾" onPress={(e) => setSortMenu({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY })} />
            </View>
            {group && (
              <View style={s.groupBar}>
                <Tap onPress={() => setGroup(null)} hitSlop={8}><Text style={s.back}>‹ Back</Text></Tap>
                <Text style={s.groupT} numberOfLines={1}>{inPlaylist ? (plGroup ? plGroup.name : '') : group.name}</Text>
                {inFolder && shown.length > 0 && <Tap onPress={() => playFolder(shown, true)} hitSlop={8}><Text style={[s.back, { marginRight: 14 }]}>⇄ Shuffle</Text></Tap>}
                {inFolder && shown.length > 0 && <Tap onPress={() => playFolder(shown, false)} hitSlop={8}><Text style={s.back}>▶ Play</Text></Tap>}
                {inPlaylist && plGroup && plGroup.uris.length > 0 && <Tap onPress={() => playPlaylist(plGroup)} hitSlop={8}><Text style={s.back}>▶ Play</Text></Tap>}
              </View>
            )}
            {tab === 'folders' && !group && (
              <Tap onPress={pickFolder} activeOpacity={0.6} style={s.row}>
                <View style={[s.thumb, { backgroundColor: 'rgba(255,255,255,0.12)' }]}><Text style={s.thumbT}>＋</Text></View>
                <View style={s.rowMid}><Text style={s.rowT}>Add folder</Text><Text style={s.rowSub}>New songs in it are added automatically</Text></View>
              </Tap>
            )}
            {tab === 'playlists' && !group && (
              <Tap onPress={() => openNewPlaylist(null)} activeOpacity={0.6} style={s.row}>
                <View style={[s.thumb, { backgroundColor: 'rgba(255,255,255,0.12)' }]}><Text style={s.thumbT}>＋</Text></View>
                <View style={s.rowMid}><Text style={s.rowT}>New playlist</Text></View>
              </Tap>
            )}
</Animated.View>
</View>}
              ListEmptyComponent={<Text style={s.empty}>{inPlaylist && !q ? 'This playlist is empty. Long-press a song and choose "Add to playlist".' : tab === 'playlists' && !group && !q ? 'No playlists yet. Tap "New playlist" above.' : tab === 'folders' && !group && !q ? 'No folders yet. Tap "Add folder" above to pick one from your phone.' : tracks.length ? 'No matches' : 'Tap + to add music from your phone'}</Text>}
              renderItem={renderItem}
            />
        <UpdateModal upd={upd} accent={accent} onClose={() => setUpd(null)} />
        {moving && (
          <Glass style={s.mvBar}>
            <Text style={s.mvT}>Drag ≡ to reorder</Text>
            <View style={s.mvRow}>
              <Tap onPress={() => setMoving(null)} style={[s.mvBtn, { backgroundColor: accent }]}><Text style={s.mvBtnT}>Done</Text></Tap>
            </View>
          </Glass>
        )}
        <MiniPlayer cur={cur} playing={playing} accent={accent} onToggle={toggle} onPrev={prev} onNext={() => next(false)} onOpen={() => listRef.current && listRef.current.scrollToOffset({ offset: 0, animated: true })} />
      <Modal hardwareAccelerated visible={settings} transparent animationType="slide" onRequestClose={() => setSettings(false)}>
        <Pressable style={s.sheetBack} onPress={() => setSettings(false)}>
          <Pressable style={s.sheet} onPress={() => {}}>
            <Glass intensity={70} style={{ borderTopLeftRadius: 26, borderTopRightRadius: 26, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, overflow: 'hidden' }}>
              <View style={s.sheetHead}>
                <Text style={s.sheetT}>Settings</Text>
                <Tap onPress={() => setSettings(false)} hitSlop={10}><Text style={s.back}>Done</Text></Tap>
              </View>
              <ScrollView style={{ maxHeight: 520 }} contentContainerStyle={{ paddingBottom: 28 }}>
                <Text style={s.setSec}>PLAYBACK</Text>
                <SRow label="Shuffle" right={<Switch value={shuffle} onValueChange={(v) => { setShuffle(v); applyShuffle(v); }} trackColor={{ false: 'rgba(255,255,255,0.2)', true: accent }} thumbColor="#fff" />} />
                <SRow label="Repeat" value={repeat === 'one' ? 'One song' : repeat === 'all' ? 'All songs' : 'Off'} onPress={() => setRepeat(repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off')} />
                <SRow label="Speed" value={`${rate}x`} onPress={cycleRate} />
                <SRow label="Sleep timer" value={sleep ? `${sleep} min` : 'Off'} onPress={cycleSleep} />

                <Text style={s.setSec}>LIBRARY</Text>
                <SRow label="Sort by" value={sortLabel(sort)} onPress={() => { setSettings(false); setTimeout(() => setSortMenu({ x: winH, y: 120 }), 300); }} />
                <SRow label="Auto-add new songs from folders" right={<Switch value={autoSync} onValueChange={setAutoSync} trackColor={{ false: 'rgba(255,255,255,0.2)', true: accent }} thumbColor="#fff" />} />
                <SRow label="Find missing lyrics online" right={<Switch value={onlineLyrics} onValueChange={setOnlineLyrics} trackColor={{ false: 'rgba(255,255,255,0.2)', true: accent }} thumbColor="#fff" />} />
                <Text style={[s.rowSub, { paddingHorizontal: 22, marginBottom: 6 }]}>Looks songs up by title and artist on lrclib.net (a free, public lyrics database). Only songs whose tags have no lyrics are sent.</Text>
                <SRow label="Add folder" value="›" onPress={() => { setSettings(false); setTimeout(pickFolder, 300); }} />
                {folders.length > 0 && <SRow label="Sync folders now" value="›" onPress={() => { setSettings(false); syncRef.current(true); }} />}
                {folders.map((f) => (
                  <View key={f.uri} style={s.folderRow}>
                    <Text style={s.folderT} numberOfLines={1}>📁  {f.name}</Text>
                    <Tap onPress={() => removeFolder(f)} hitSlop={10}><Text style={s.folderX}>✕</Text></Tap>
                  </View>
                ))}
                <SRow label="Remove all songs" danger onPress={clearAll} />

                <Text style={s.setSec}>STATS</Text>
                <SRow label="Listening stats" value="›" onPress={() => { setSettings(false); setTimeout(() => setStatsOpen(true), 300); }} />
                {seasonYear() != null && <SRow label={`Your ${seasonYear()} Wrapped`} value="▶" onPress={() => openWrapped(seasonYear())} />}

                <Text style={s.setSec}>BACKUP</Text>
                <SRow label="Automatic backups" value={ab.error ? '⚠' : ab.folderName ? 'Folder ✓' : 'On'} onPress={() => { setSettings(false); setTimeout(openBackups, 300); }} />
                <SRow label="Export backup" value="›" onPress={exportBackup} />
                <SRow label="Restore from backup" value="›" onPress={restoreBackup} />
                {pendingN > 0 && <SRow label="Songs waiting from backup" value={String(pendingN)} onPress={clearPending} />}

                <Text style={s.setSec}>ABOUT</Text>
                <SRow label="Check for updates" value={updMsg || '›'} onPress={checkNow} />
                <SRow label="MP3 Nano" onPress={tapVersion} value={devLeft <= 2 ? `${devLeft} more ${devLeft === 1 ? 'tap' : 'taps'}…` : `v${CURRENT}  ·  ${tracks.length} ${tracks.length === 1 ? 'song' : 'songs'}`} />
                {devOn && <SRow label="Developer settings" value="›" onPress={() => { setSettings(false); setTimeout(() => setDevOpen(true), 300); }} />}
              </ScrollView>
            </Glass>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal hardwareAccelerated statusBarTranslucent visible={!!sortMenu} transparent animationType="fade" onRequestClose={() => setSortMenu(null)}>
        <Pressable style={{ flex: 1 }} onPress={() => setSortMenu(null)}>
          {sortMenu && (
            <View style={{ position: 'absolute', width: 230, left: Math.max(12, Math.min(sortMenu.x - 115, winW - 242)), top: Math.max(40, Math.min(sortMenu.y + 18, winH - sortChoices.length * 50 - 30)) }}>
              <Glass intensity={90} style={{ borderRadius: 16, backgroundColor: '#1b1740' }}>
                {sortChoices.map((x) => (
                  <Tap key={x.id} onPress={() => { setSort(x.id); setSortMenu(null); }} style={[s.menuItem, { flexDirection: 'row', justifyContent: 'space-between' }]}>
                    <Text style={[s.menuT, sort === x.id && { color: accent }]}>{(grouping && x.group) || x.label}</Text>
                    {sort === x.id && <Text style={[s.menuT, { color: accent }]}>✓</Text>}
                  </Tap>
                ))}
              </Glass>
            </View>
          )}
        </Pressable>
      </Modal>
      <DevSheet visible={devOpen} onClose={() => setDevOpen(false)} onLock={() => { setDevOpen(false); saveDev(false); }} onWrapped={openWrapped} libraryFile={STORE} songCount={tracks.length} />
      <QueueSheet visible={queueOpen} onClose={() => setQueueOpen(false)} queued={queued} onPlay={playFromQueue} onRemove={removeFromQueue} onClear={clearQueue} />
      <ActionSheet data={sheetData()} onClose={() => setSheet(null)} />
      <Modal hardwareAccelerated visible={!!picker} transparent animationType="slide" onRequestClose={() => setPicker(null)}>
        <Pressable style={s.sheetBack} onPress={() => setPicker(null)}>
          <Pressable style={s.sheet} onPress={() => {}}>
            <Glass intensity={70} style={{ borderTopLeftRadius: 26, borderTopRightRadius: 26, borderBottomLeftRadius: 0, borderBottomRightRadius: 0, overflow: 'hidden' }}>
              <View style={s.sheetHead}>
                <Text style={s.sheetT}>Add to playlist</Text>
                <Tap onPress={() => setPicker(null)} hitSlop={10}><Text style={s.back}>Done</Text></Tap>
              </View>
              <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ paddingBottom: 24 }}>
                <SRow label="＋  New playlist" onPress={() => { const u = picker && picker.uri; setPicker(null); setTimeout(() => openNewPlaylist(u), 250); }} />
                {playlists.map((pl) => {
                  const has = !!picker && pl.uris.includes(picker.uri);
                  return <SRow key={pl.id} label={pl.name} onPress={() => toggleInPlaylist(pl.id, picker.uri)} right={<Text style={[s.setV, has && { color: accent, fontWeight: '800' }]}>{has ? '✓' : plural(pl.uris.length, 'song')}</Text>} />;
                })}
                {playlists.length === 0 && <Text style={[s.stEmpty, { paddingHorizontal: 22 }]}>No playlists yet. Create one above.</Text>}
              </ScrollView>
            </Glass>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal hardwareAccelerated visible={!!nameDlg} transparent animationType="fade" onRequestClose={() => setNameDlg(null)}>
        <Pressable style={[s.sheetBack, { justifyContent: 'flex-start', paddingTop: 110, paddingHorizontal: 24 }]} onPress={() => setNameDlg(null)}>
          <Pressable onPress={() => {}}>
            <Glass intensity={70} style={{ borderRadius: 22, padding: 20 }}>
              <Text style={s.sheetT}>{nameDlg && nameDlg.mode === 'rename' ? 'Rename playlist' : 'New playlist'}</Text>
              <TextInput value={nameText} onChangeText={setNameText} autoFocus maxLength={60} placeholder="Playlist name" placeholderTextColor="rgba(255,255,255,0.4)" returnKeyType="done" onSubmitEditing={submitName} style={[s.search, { marginTop: 14 }]} />
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 16 }}>
                <Tap onPress={() => setNameDlg(null)} hitSlop={8}><Text style={[s.back, { color: 'rgba(255,255,255,0.65)' }]}>Cancel</Text></Tap>
                <Tap onPress={submitName} hitSlop={8}><Text style={[s.back, { color: accent, marginRight: 0, opacity: nameText.trim() ? 1 : 0.4 }]}>{nameDlg && nameDlg.mode === 'rename' ? 'Save' : 'Create'}</Text></Tap>
              </View>
            </Glass>
          </Pressable>
        </Pressable>
      </Modal>
      <StatsSheet visible={statsOpen} onClose={closeStats} onWrapped={openWrapped} accent={accent} libUris={libUris} />
        <Wrapped year={wrappedYear} tracks={tracks} onClose={() => setWrappedYear(null)} />
      <LyricsSheet track={lyricsFor} onClose={closeLyrics} onFind={lookupLyrics} auto={onlineLyrics} />
      <Modal hardwareAccelerated visible={menu} transparent animationType="fade" onRequestClose={() => setMenu(false)}>
        <Pressable style={{ flex: 1 }} onPress={() => setMenu(false)}>
          <View style={s.menu}>
            <Glass style={{ borderRadius: 16, overflow: 'hidden' }}>
              <Tap onPress={pickFiles} style={s.menuItem}><Text style={s.menuT}>Add file(s)</Text></Tap>
              <View style={s.menuSep} />
              <Tap onPress={pickFolder} style={s.menuItem}><Text style={s.menuT}>Add folder</Text></Tap>
              {folders.length > 0 && <View style={s.menuSep} />}
              {folders.length > 0 && <Text style={s.menuHead}>Synced folders</Text>}
              {folders.map((f) => (
                <View key={f.uri} style={s.folderRow}>
                  <Text style={s.folderT} numberOfLines={1}>{f.name}</Text>
                  <Tap onPress={() => removeFolder(f)} hitSlop={10}><Text style={s.folderX}>✕</Text></Tap>
                </View>
              ))}
              {folders.length > 0 && <View style={s.menuSep} />}
              {folders.length > 0 && <Tap onPress={() => { setMenu(false); syncRef.current(true); }} style={s.menuItem}><Text style={s.menuT}>Sync folders now</Text></Tap>}
            </Glass>
          </View>
        </Pressable>
      </Modal>
      </SafeAreaView>
    </View>
  );
}

const D = 160;

const g = StyleSheet.create({
  glass: { overflow: 'hidden', borderRadius: 30, borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', borderTopColor: 'rgba(255,255,255,0.4)', backgroundColor: 'rgba(255,255,255,0.04)' },
});

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0a0920' },
  safe: { flex: 1, paddingTop: Platform.OS === 'android' ? RNStatusBar.currentHeight : 0, paddingHorizontal: 16, paddingBottom: 12 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', paddingVertical: 12, paddingHorizontal: 4 },
  title: { color: '#fff', fontSize: 28, fontFamily: 'Montserrat-ExtraBoldItalic', fontWeight: 'normal', letterSpacing: -0.5, textShadowColor: 'rgba(140,120,255,0.55)', textShadowOffset: { width: 0, height: 0 }, textShadowRadius: 14 },
  sub: { color: 'rgba(255,255,255,0.6)', fontSize: 14, marginTop: 2 },
  menu: { position: 'absolute', top: 90, right: 20, width: 240 },
  gear: { color: '#fff', fontSize: 22, marginTop: -2 },
  sheetBack: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { width: '100%' },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22, paddingTop: 20, paddingBottom: 8 },
  sheetT: { color: '#fff', fontSize: 22, fontWeight: '700' },
  setSec: { color: 'rgba(255,255,255,0.5)', fontSize: 12, letterSpacing: 1, paddingHorizontal: 22, paddingTop: 18, paddingBottom: 4 },
  setRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 13, paddingHorizontal: 22 },
  setL: { color: '#fff', fontSize: 16, flex: 1, paddingRight: 12 },
  setV: { color: 'rgba(255,255,255,0.6)', fontSize: 15 },
  menuHead: { color: 'rgba(255,255,255,0.5)', fontSize: 12, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 2 },
  folderRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 18 },
  folderT: { flex: 1, color: 'rgba(255,255,255,0.85)', fontSize: 14 },
  folderX: { color: 'rgba(255,255,255,0.6)', fontSize: 16, paddingLeft: 12 },
  groupBar: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
  back: { color: '#fff', fontSize: 16, fontWeight: '600', marginRight: 14 },
  groupT: { flex: 1, color: 'rgba(255,255,255,0.8)', fontSize: 16 },
  menuItem: { paddingVertical: 15, paddingHorizontal: 18 },
  menuT: { color: '#fff', fontSize: 16, fontWeight: '600' },
  menuSep: { height: 1, backgroundColor: 'rgba(255,255,255,0.15)' },
  addBtn: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  card: { padding: 16, alignItems: 'center' },
  discWrap: { width: D, height: D, borderRadius: D / 2, backgroundColor: '#101014', shadowOpacity: 0.6, shadowRadius: 26, shadowOffset: { width: 0, height: 8 }, elevation: 14 },
  disc: { width: D, height: D, borderRadius: D / 2, backgroundColor: '#101014', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  discArt: { position: 'absolute', width: D, height: D, borderRadius: D / 2 },
  spindle: { width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(16,16,20,0.92)', borderWidth: 2, borderColor: 'rgba(255,255,255,0.35)', alignItems: 'center', justifyContent: 'center' },
  groove: { position: 'absolute', borderWidth: 1, borderColor: 'rgba(255,255,255,0.07)' },
  labelImg: { position: 'absolute', width: 76, height: 76, borderRadius: 38 },
  label: { width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center' },
  labelDot: { position: 'absolute', top: 7, width: 8, height: 8, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.85)' },
  hole: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#101014' },
  shine: { ...StyleSheet.absoluteFillObject, borderRadius: D / 2 },
  kicker: { color: 'rgba(255,255,255,0.5)', fontSize: 11, fontWeight: '700', letterSpacing: 2.5, marginTop: 14 },
  now: { color: '#fff', fontSize: 21, fontWeight: '800', flexShrink: 1 },
  nowSub: { color: 'rgba(255,255,255,0.6)', fontSize: 13, marginTop: 2 },
  barHit: { alignSelf: 'stretch', height: 28, justifyContent: 'center', marginTop: 8 },
  bar: { height: 5, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 3, overflow: 'hidden' },
  fill: { height: 5, borderRadius: 3 },
  knob: { position: 'absolute', width: 14, height: 14, borderRadius: 7, backgroundColor: '#fff', top: 7, shadowOpacity: 0.9, shadowRadius: 6, elevation: 5 },
  times: { alignSelf: 'stretch', flexDirection: 'row', justifyContent: 'space-between' },
  time: { color: 'rgba(255,255,255,0.6)', fontSize: 12 },
  ctrls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  sk2: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  sk2T: { color: 'rgba(255,255,255,0.7)', fontSize: 13, fontWeight: '700' },
  sk: { width: 50, height: 60, alignItems: 'center', justifyContent: 'center' },
  play: { width: 68, height: 68, borderRadius: 34, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', marginHorizontal: 6, shadowOpacity: 0.7, shadowRadius: 18, elevation: 10 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 },
  pill: { paddingVertical: 6, paddingHorizontal: 14, marginVertical: 3, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.1)', marginHorizontal: 4, borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)' },
  pillOn: { backgroundColor: '#fff' },
  pillT: { color: 'rgba(255,255,255,0.85)', fontSize: 13, fontWeight: '600' },
  pillTOn: { color: '#1b1740' },
  list: { flex: 1 },
  search: { marginTop: 14, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.1)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', color: '#fff' },
  empty: { color: 'rgba(255,255,255,0.55)', textAlign: 'center', marginTop: 30, paddingHorizontal: 20 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, paddingHorizontal: 12, marginVertical: 4, borderRadius: 18, borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', backgroundColor: 'rgba(255,255,255,0.08)' },
  handle: { paddingHorizontal: 12, paddingVertical: 10, marginLeft: 4 },
  handleT: { color: 'rgba(255,255,255,0.75)', fontSize: 24, lineHeight: 26 },
  thumb: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  thumbT: { color: 'rgba(255,255,255,0.9)', fontSize: 20 },
  rowMid: { flex: 1, marginLeft: 12 },
  rowT: { color: 'rgba(255,255,255,0.88)', fontSize: 16 },
  rowSub: { color: 'rgba(255,255,255,0.45)', fontSize: 12, marginTop: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', maxWidth: '100%', marginTop: 4 },
  heart: { color: 'rgba(255,255,255,0.6)', fontSize: 24, marginLeft: 10 },
  heartSm: { color: 'rgba(255,255,255,0.4)', fontSize: 20, marginLeft: 10 },
  listPills: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 8, marginBottom: 6 },
  rowTOn: { color: '#fff', fontWeight: '700' },
  eq: { flexDirection: 'row', alignItems: 'flex-end', height: 16, marginLeft: 8 },
  eqBar: { width: 3, height: 16, borderRadius: 2, backgroundColor: '#fff', marginHorizontal: 1 },
  mvBar: { marginHorizontal: 12, marginBottom: 6, padding: 10, borderRadius: 18 },
  mvT: { color: '#fff', fontSize: 13, fontWeight: '600', textAlign: 'center', marginBottom: 8 },
  mvRow: { flexDirection: 'row', justifyContent: 'space-between' },
  mvBtn: { flex: 1, marginHorizontal: 3, paddingVertical: 9, borderRadius: 14, alignItems: 'center', backgroundColor: 'rgba(255,255,255,0.14)' },
  mvBtnT: { color: '#fff', fontSize: 12, fontWeight: '700' },
  hint: { color: 'rgba(255,255,255,0.35)', fontSize: 11, textAlign: 'center', paddingBottom: 8 },
  statsSheet: { borderTopLeftRadius: 26, borderTopRightRadius: 26, backgroundColor: '#17133d', borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)', overflow: 'hidden' },
  stKick: { color: 'rgba(255,255,255,0.5)', fontSize: 12, letterSpacing: 1, marginTop: 10 },
  stBig: { fontSize: 46, fontWeight: '800', marginTop: 2 },
  stSince: { color: 'rgba(255,255,255,0.6)', fontSize: 13, marginTop: 2 },
  lyricsSrc: { color: 'rgba(255,255,255,0.4)', fontSize: 12, marginTop: 20 },
  lyrics: { color: 'rgba(255,255,255,0.92)', fontSize: 17, lineHeight: 28, marginTop: 8 },
  lrcLine: { color: 'rgba(255,255,255,0.38)', fontSize: 26, lineHeight: 34, fontWeight: '800', paddingVertical: 9 },
  lrcPast: { color: 'rgba(255,255,255,0.55)' },
  lrcOn: { color: '#fff' },
  stEmpty: { color: 'rgba(255,255,255,0.55)', marginTop: 24, marginBottom: 12 },
  updBack: { flex: 1, backgroundColor: 'rgba(0,0,0,0.62)', alignItems: 'center', justifyContent: 'center', padding: 26 },
  updKick: { color: 'rgba(255,255,255,0.5)', fontSize: 11, letterSpacing: 1.6, fontWeight: '700' },
  updTitle: { color: '#fff', fontSize: 24, fontWeight: '800', marginTop: 6 },
  updVer: { fontSize: 14, fontWeight: '700', marginTop: 6 },
  updNotes: { color: 'rgba(255,255,255,0.75)', fontSize: 13, lineHeight: 19 },
  updTrack: { height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.16)', overflow: 'hidden' },
  updFill: { height: 6, borderRadius: 3 },
  updStatus: { color: 'rgba(255,255,255,0.7)', fontSize: 13, marginTop: 8 },
  updBtn: { flex: 1, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  updGhost: { backgroundColor: 'rgba(255,255,255,0.12)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.18)' },
  updGhostT: { color: '#fff', fontSize: 15, fontWeight: '700' },
  updGoT: { color: '#1b1740', fontSize: 15, fontWeight: '800' },
  stSecRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 22, marginBottom: 8 },
  stAll: { fontSize: 13, fontWeight: '700' },
  stSec: { color: 'rgba(255,255,255,0.5)', fontSize: 12, letterSpacing: 1, marginTop: 22, marginBottom: 8 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 18 },
  tile: { width: '48%', paddingVertical: 12, paddingHorizontal: 14, marginBottom: 10, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.08)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  tileV: { color: '#fff', fontSize: 20, fontWeight: '800' },
  tileL: { color: 'rgba(255,255,255,0.55)', fontSize: 12, marginTop: 2 },
  chart: { flexDirection: 'row', justifyContent: 'space-between' },
  chartCol: { flex: 1, alignItems: 'center' },
  chartBarWrap: { height: 74, justifyContent: 'flex-end' },
  chartBar: { width: 22, borderRadius: 6 },
  chartL: { color: 'rgba(255,255,255,0.55)', fontSize: 12, marginTop: 6 },
  chartV: { color: 'rgba(255,255,255,0.4)', fontSize: 10, marginTop: 1, height: 12 },
  rank: { flexDirection: 'row', alignItems: 'center', paddingVertical: 7 },
  rankN: { color: 'rgba(255,255,255,0.4)', fontSize: 15, fontWeight: '700', width: 24 },
  rankT: { color: 'rgba(255,255,255,0.9)', fontSize: 15 },
  rankSub: { color: 'rgba(255,255,255,0.45)', fontSize: 12, marginTop: 1 },
  rankR: { color: 'rgba(255,255,255,0.65)', fontSize: 12, marginLeft: 10 },
});

/* ---------- show errors on screen instead of crashing ---------- */
class Boundary extends React.Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  render() { return this.state.err ? <ErrView text={String(this.state.err.stack || this.state.err)} /> : this.props.children; }
}
const ErrView = ({ text }) => (
  <View style={{ flex: 1, backgroundColor: '#1a0b0b', paddingTop: 50, padding: 16 }}>
    <Text style={{ color: '#ff8a8a', fontSize: 18, fontWeight: '700' }}>Something went wrong</Text>
    <Text style={{ color: '#ccc', marginVertical: 8 }}>Please screenshot this and send it over.</Text>
    <ScrollView><Text selectable style={{ color: '#fff', fontSize: 12 }}>{text}</Text></ScrollView>
  </View>
);
export default function App() {
  const [err, setErr] = useState(null);
  const [fontsLoaded, fontError] = useFonts({ 'Montserrat-ExtraBoldItalic': require('./assets/fonts/Montserrat-ExtraBoldItalic.ttf') });
  useEffect(() => {
    if (global.ErrorUtils) global.ErrorUtils.setGlobalHandler((e) => setErr(String((e && e.stack) || e)));
  }, []);
  if (!err && !fontsLoaded && !fontError) return <View style={{ flex: 1, backgroundColor: '#0a0920' }} />;
  if (err) return <ErrView text={err} />;
  if (Platform.OS === 'web') {
    // the layout is phone-shaped: keep it a centred column when the desktop window is wide
    return (
      <View style={{ flex: 1, backgroundColor: '#0a0920', alignItems: 'center' }}>
        <View style={{ flex: 1, width: '100%', maxWidth: 560 }}><Boundary><Player /></Boundary></View>
      </View>
    );
  }
  return <Boundary><Player /></Boundary>;
}
