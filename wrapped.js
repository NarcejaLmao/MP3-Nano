// MP3 Nano Wrapped: a full-screen, story-style recap of one year of listening, built from summarizeYear().
// It plays by itself like a video. Tap the right side to skip ahead, the left side to go back, hold to pause.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Image, Modal, Pressable, Animated, Easing, StyleSheet, Platform, StatusBar, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import * as FileSystem from 'expo-file-system';
import { load, summarizeYear, TEST_YEAR } from './stats';
import { splitArtists } from './artists';
import { writeAtomic, readJson } from './storage';

const SEEN_FILE = FileSystem.documentDirectory + 'wrapped.json';
const MIN_AUTO_MS = 10 * 60000; // don't pop up a recap of a few minutes of listening

// A year's Wrapped is only around from December 25th of that year through January 3rd of the next one.
// seasonYear: the year whose Wrapped is out right now, or null outside that window.
export const seasonYear = (now = new Date()) => {
  if (now.getMonth() === 11 && now.getDate() >= 25) return now.getFullYear();
  if (now.getMonth() === 0 && now.getDate() <= 3) return now.getFullYear() - 1;
  return null;
};
export const wrappedReady = (year, now = new Date()) => year === TEST_YEAR || year === seasonYear(now); // the test year is for developers

// The year to show automatically right now, or null. Each year pops up by itself only once.
export async function wrappedDue(now = new Date()) {
  const year = seasonYear(now);
  if (year == null) return null;
  const seen = await readJson(SEEN_FILE).catch(() => null);
  if (seen && seen.year >= year) return null;
  await load();
  return summarizeYear(year).totalMs >= MIN_AUTO_MS ? year : null;
}
export const markWrappedSeen = (year) => writeAtomic(SEEN_FILE, JSON.stringify({ year })).catch(() => {});

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BOLD = 'Montserrat-ExtraBoldItalic';
const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const mins = (ms) => Math.round(ms / 60000);
const count = (n, w) => `${num(n)} ${w}${n === 1 ? '' : 's'}`;

// background gradient, the two floating shapes, and the highlight colour of each scene
const LOOKS = [
  { bg: ['#1b0b4b', '#5b1fb8'], a: '#ff4fa3', b: '#37e6c4', hi: '#ffe45c' },
  { bg: ['#ff3d7f', '#7a1f8f'], a: '#ffd23f', b: '#3a0ca3', hi: '#ffe45c' },
  { bg: ['#043d3a', '#0b8f6a'], a: '#c6ff4d', b: '#00c2ff', hi: '#c6ff4d' },
  { bg: ['#ff6a00', '#b3124f'], a: '#ffe45c', b: '#5f0f8f', hi: '#ffe45c' },
  { bg: ['#0a1a6b', '#1463d8'], a: '#37e6c4', b: '#ff4fa3', hi: '#7df9ff' },
];

// Slides and springs its children in after `delay`.
const Rise = ({ delay = 0, from = 60, zoom, style, children }) => {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.sequence([Animated.delay(delay), Animated.spring(v, { toValue: 1, friction: 7, tension: 45, useNativeDriver: true })]);
    a.start();
    return () => a.stop();
  }, []);
  const move = zoom
    ? { scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.2, 1] }) }
    : { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [from, 0] }) };
  return <Animated.View style={[style, { opacity: v.interpolate({ inputRange: [0, 0.6], outputRange: [0, 1], extrapolate: 'clamp' }), transform: [move] }]}>{children}</Animated.View>;
};

// A value that runs from 0 to 1 over and over.
const useLoop = (ms) => {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(Animated.timing(v, { toValue: 1, duration: ms, easing: Easing.linear, useNativeDriver: true }));
    a.start();
    return () => a.stop();
  }, []);
  return v;
};

const CountUp = ({ to, delay = 500, ms = 2200, style }) => {
  const [n, setN] = useState(0);
  useEffect(() => {
    const start = Date.now() + delay;
    const id = setInterval(() => {
      const p = Math.max(0, Math.min(1, (Date.now() - start) / ms));
      setN(to * (1 - Math.pow(1 - p, 3)));
      if (p === 1) clearInterval(id);
    }, 33);
    return () => clearInterval(id);
  }, [to]);
  return <Text style={style} numberOfLines={1} adjustsFontSizeToFit>{num(n)}</Text>;
};

// The colour of a new scene bursts out as a growing circle, then spinning rings and drifting blobs keep it moving.
const Backdrop = ({ look, w, h, year }) => {
  const grow = useRef(new Animated.Value(0)).current;
  const spin = useLoop(14000);
  const drift = useLoop(9000);
  useEffect(() => { Animated.timing(grow, { toValue: 1, duration: 650, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(); }, []);
  const d = Math.hypot(w, h) * 1.1;
  const turn = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  const back = spin.interpolate({ inputRange: [0, 1], outputRange: ['360deg', '0deg'] });
  const float = drift.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 40, 0] });
  const slide = drift.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, -120, 0] });
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Animated.View style={{ position: 'absolute', left: (w - d) / 2, top: (h - d) / 2, width: d, height: d, borderRadius: d / 2, overflow: 'hidden', transform: [{ scale: grow }] }}>
        <LinearGradient colors={look.bg} style={{ flex: 1 }} />
      </Animated.View>
      <Animated.View style={[st.blob, { backgroundColor: look.a, top: -w * 0.35, right: -w * 0.35, width: w * 0.9, height: w * 0.9, borderRadius: w * 0.22, transform: [{ rotate: turn }, { translateY: float }] }]} />
      <Animated.View style={[st.blob, { backgroundColor: look.b, bottom: -w * 0.4, left: -w * 0.4, width: w, height: w, borderRadius: w * 0.3, transform: [{ rotate: back }, { translateX: float }] }]} />
      {[0.55, 0.8, 1.05].map((k, i) => (
        <Animated.View key={k} style={{ position: 'absolute', left: w / 2 - (w * k) / 2, top: h / 2 - (w * k) / 2, width: w * k, height: w * k, borderRadius: w * k, borderWidth: 2, borderStyle: Platform.OS === 'ios' ? 'solid' : 'dashed', borderColor: 'rgba(255,255,255,0.12)', transform: [{ rotate: i % 2 ? back : turn }] }} />
      ))}
      <Animated.Text numberOfLines={1} style={[st.ghost, { top: h * 0.1, width: w * 3, transform: [{ translateX: slide }] }]}>{`${year}  ${year}  ${year}`}</Animated.Text>
      <Animated.Text numberOfLines={1} style={[st.ghost, { bottom: h * 0.04, width: w * 3, left: -w, transform: [{ translateX: float }] }]}>WRAPPED  WRAPPED</Animated.Text>
    </View>
  );
};

const Confetti = ({ w, h }) => {
  const fall = useLoop(4200);
  const bits = useMemo(() => Array.from({ length: 36 }, (_, i) => ({ x: Math.random() * w, at: Math.random(), c: ['#ffe45c', '#ff4fa3', '#37e6c4', '#7df9ff', '#fff'][i % 5], s: 6 + Math.random() * 8 })), [w]);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {bits.map((b, i) => {
        // each piece starts at its own point of the fall and wraps back to the top
        const y = fall.interpolate({ inputRange: [0, 1 - b.at, Math.min(1, 1 - b.at + 0.0001), 1], outputRange: [b.at * h, h, 0, b.at * h] });
        return <Animated.View key={i} style={{ position: 'absolute', left: b.x, top: -20, width: b.s, height: b.s * 1.8, backgroundColor: b.c, transform: [{ translateY: y }, { rotate: `${i * 37}deg` }] }} />;
      })}
    </View>
  );
};

const Art = ({ uri, size, round, look }) => (uri
  ? <Image resizeMethod="resize" source={{ uri }} style={{ width: size, height: size, borderRadius: round ? size / 2 : size * 0.12 }} />
  : <LinearGradient colors={[look.a, look.b]} style={{ width: size, height: size, borderRadius: round ? size / 2 : size * 0.12, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#fff', fontSize: size * 0.4 }}>♪</Text></LinearGradient>);

const Record = ({ uri, size, look }) => {
  const spin = useLoop(5000);
  return (
    <Animated.View style={[st.record, { width: size, height: size, borderRadius: size / 2, transform: [{ rotate: spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }]}>
      <Art uri={uri} size={size * 0.66} round look={look} />
      <View style={st.hole} />
    </Animated.View>
  );
};

const Rank = ({ i, title, sub, uri, look, round }) => (
  <Rise delay={400 + i * 280} style={st.rank}>
    <Text style={[st.rankN, { color: look.hi }]}>{i + 1}</Text>
    <Art uri={uri} size={48} round={round} look={look} />
    <View style={{ flex: 1, marginLeft: 12 }}>
      <Text style={st.rankT} numberOfLines={1}>{title}</Text>
      <Text style={st.rankS} numberOfLines={1}>{sub}</Text>
    </View>
  </Rise>
);

const personality = (Y) => {
  const share = Y.topArtist && Y.totalMs ? Y.topArtist.ms / Y.totalMs : 0;
  if (share >= 0.35) return ['The Superfan', `${Y.topArtist.name} got ${Math.min(100, Math.round(share * 100))}% of your listening. That's loyalty.`];
  if (Y.topSong && Y.topSong.plays >= 50) return ['The Repeater', `You played "${Y.topSong.name}" ${num(Y.topSong.plays)} times. Once is never enough.`];
  if (Y.uniqueArtists >= 50) return ['The Explorer', `${num(Y.uniqueArtists)} artists. You never stay in one place.`];
  if (Y.longestStreak >= 30) return ['The Daily Devotee', `${Y.longestStreak} days in a row. Music is part of your routine.`];
  return ['The Easy Listener', 'You press play when the moment is right.'];
};

// The scenes of the video, in order. Scenes with nothing to show are left out.
function buildScenes(Y, tracks, w) {
  const byUri = new Map(tracks.map((t) => [t.uri, t]));
  const cover = (song) => {
    if (!song) return null;
    const t = byUri.get(song.id) || tracks.find((x) => x.name === song.name && x.artist === song.artist);
    return t ? t.cover : null;
  };
  // the artwork of an artist or album: the cover of their most listened song that has one
  const coverBy = (test) => { const s = Y.songs.find((x) => test(x) && cover(x)); return cover(s); };
  // whole names only, as the ranking counts them: a plain substring search gave "Al" the cover of an "Alan Walker" song
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const artistCover = (name) => coverBy((x) => splitArtists(x.artist).some((n) => same(n, name)));
  // by album AND artist: many artists have a "Greatest Hits"
  const albumCover = (album) => coverBy((x) => same(x.album, album.name) && same(splitArtists(x.artist)[0], album.artist));
  const Kick = ({ children, delay = 100 }) => <Rise delay={delay}><Text style={st.kick}>{children}</Text></Rise>;
  const scenes = [];
  const add = (ms, render) => scenes.push({ ms, render });

  add(4500, (look) => (<>
    <Kick>MP3 NANO</Kick>
    <Rise delay={450} zoom><Text style={[st.huge, { color: look.hi, fontSize: Math.floor(w * 0.13) }]} numberOfLines={1} adjustsFontSizeToFit>WRAPPED</Text></Rise>
    <Rise delay={1000} zoom><Text style={st.yearBig}>{Y.year}</Text></Rise>
    <Rise delay={1900}><Text style={st.line}>Your year in music. Turn it up.</Text></Rise>
  </>));

  add(6500, (look) => (<>
    <Kick>This year you listened for</Kick>
    <CountUp to={mins(Y.totalMs)} style={[st.huge, { color: look.hi }]} />
    <Rise delay={400}><Text style={st.mid}>minutes</Text></Rise>
    <Rise delay={2900}><Text style={st.line}>{Y.totalMs >= 86400000 ? `That's ${(Y.totalMs / 86400000).toFixed(1)} whole days of music.` : `That's ${(Y.totalMs / 3600000).toFixed(1)} hours of music.`}</Text></Rise>
    <Rise delay={3500}><Text style={st.line}>{count(Y.plays, 'play')} · {count(Y.uniqueSongs, 'song')} · {count(Y.uniqueArtists, 'artist')}</Text></Rise>
  </>));

  if (Y.topMonth) {
    const max = Math.max(1, ...Y.months);
    add(6500, (look) => (<>
      <Kick>Your biggest month was</Kick>
      <Rise delay={1500} zoom><Text style={[st.big, { color: look.hi }]} numberOfLines={1} adjustsFontSizeToFit>{MONTHS[Y.topMonth.month]}</Text></Rise>
      <View style={st.bars}>
        {Y.months.map((ms, i) => (
          <View key={i} style={st.barCol}>
            <Rise delay={300 + i * 90} from={150}><View style={[st.bar, { height: Math.max(4, (ms / max) * 150), backgroundColor: i === Y.topMonth.month ? look.hi : 'rgba(255,255,255,0.45)' }]} /></Rise>
            <Text style={st.barL}>{MONTHS[i][0]}</Text>
          </View>
        ))}
      </View>
      <Rise delay={2200}><Text style={st.line}>{num(mins(Y.topMonth.ms))} minutes in that month alone.</Text></Rise>
    </>));
  }

  if (Y.topArtist) {
    add(7000, (look) => (<>
      <Kick>One artist stood above the rest…</Kick>
      <Rise delay={1900} zoom style={st.center}><Record uri={artistCover(Y.topArtist.name)} size={w * 0.6} look={look} /></Rise>
      <Rise delay={2400}><Text style={[st.big, { color: look.hi }]} numberOfLines={2} adjustsFontSizeToFit>{Y.topArtist.name}</Text></Rise>
      <Rise delay={2900}><Text style={st.line}>{num(mins(Y.topArtist.ms))} minutes · {count(Y.topArtist.plays, 'play')}</Text></Rise>
    </>));
    if (Y.topArtists.length > 1) add(6500, (look) => (<>
      <Kick>Your top artists</Kick>
      {Y.topArtists.map((a, i) => <Rank key={a.name} i={i} title={a.name} sub={`${num(mins(a.ms))} minutes`} uri={artistCover(a.name)} look={look} round />)}
    </>));
  }

  if (Y.topSong) {
    add(7000, (look) => (<>
      <Kick>And the song you couldn't quit?</Kick>
      <Rise delay={1700} zoom style={st.center}><Record uri={cover(Y.topSong)} size={w * 0.66} look={look} /></Rise>
      <Rise delay={2200}><Text style={[st.mid, { color: look.hi }]} numberOfLines={2}>{Y.topSong.name}</Text></Rise>
      <Rise delay={2500}><Text style={st.line}>{Y.topSong.artist || 'Unknown artist'}</Text></Rise>
      <Rise delay={3200}><Text style={st.line}>Played {count(Y.topSong.plays, 'time')}.</Text></Rise>
    </>));
    if (Y.topSongs.length > 1) add(7000, (look) => (<>
      <Kick>Your top songs</Kick>
      {Y.topSongs.map((t, i) => <Rank key={t.id} i={i} title={t.name} sub={`${t.artist || 'Unknown artist'} · ${count(t.plays, 'play')}`} uri={cover(t)} look={look} />)}
    </>));
  }

  if (Y.topAlbum) {
    add(5500, (look) => (<>
      <Kick>The album you lived in</Kick>
      <Rise delay={700} zoom style={st.center}><Art uri={albumCover(Y.topAlbum)} size={w * 0.62} look={look} /></Rise>
      <Rise delay={1300}><Text style={[st.mid, { color: look.hi }]} numberOfLines={2}>{Y.topAlbum.name}</Text></Rise>
      <Rise delay={1700}><Text style={st.line}>{Y.topAlbum.artist}</Text></Rise>
      <Rise delay={2200}><Text style={st.line}>{num(mins(Y.topAlbum.ms))} minutes</Text></Rise>
    </>));
  }

  if (Y.bestDay) {
    add(6000, (look) => (<>
      <Kick>Your longest streak</Kick>
      <CountUp to={Y.longestStreak} ms={1500} style={[st.huge, { color: look.hi }]} />
      <Rise delay={500}><Text style={st.mid}>{Y.longestStreak === 1 ? 'day in a row' : 'days in a row'}</Text></Rise>
      <Rise delay={2300}><Text style={st.line}>Your biggest day was {MONTHS[Number(Y.bestDay.day.slice(5, 7)) - 1]} {Number(Y.bestDay.day.slice(8))}, with {num(mins(Y.bestDay.ms))} minutes.</Text></Rise>
    </>));
  }

  const [title, why] = personality(Y);
  add(6000, (look) => (<>
    <Kick>Your listening personality is</Kick>
    <Rise delay={1600} zoom><Text style={[st.huge, { color: look.hi, fontSize: 52 }]}>{title}</Text></Rise>
    <Rise delay={2600}><Text style={st.line}>{why}</Text></Rise>
  </>));

  // the closing card: everything on one screen, made to be screenshotted
  add(0, (look) => (
    <Rise zoom style={st.card}>
      <Text style={st.cardHead}>MP3 NANO WRAPPED {Y.year}</Text>
      <View style={st.center}><Art uri={cover(Y.topSong)} size={w * 0.34} look={look} /></View>
      <View style={{ flexDirection: 'row' }}>
        {[['Top artists', Y.topArtists], ['Top songs', Y.topSongs]].map(([head, list]) => (
          <View key={head} style={{ flex: 1, paddingRight: 8 }}>
            <Text style={st.cardL}>{head}</Text>
            {list.map((x, i) => <Text key={i} style={st.cardT} numberOfLines={1}>{i + 1}. {x.name}</Text>)}
          </View>
        ))}
      </View>
      <Text style={st.cardL}>Minutes listened</Text>
      <Text style={[st.big, { color: look.hi, textAlign: 'left' }]}>{num(mins(Y.totalMs))}</Text>
      <Text style={st.cardL}>Personality</Text>
      <Text style={st.cardT}>{title}</Text>
    </Rise>
  ));
  return scenes;
}

function Story({ year, tracks, onClose }) {
  const { width, height } = useWindowDimensions();
  const w = Math.min(width, 480); // on a desktop window keep the phone shape
  const [scenes] = useState(() => {
    const Y = summarizeYear(year);
    return buildScenes(Y, tracks, w);
  });
  const [at, setAt] = useState({ i: 0, run: 0 }); // run: changes on every jump, so a scene replays from its start
  const progress = useRef(new Animated.Value(0)).current;
  const done = useRef(0);
  const pressedAt = useRef(0);
  const { i } = at;
  const last = i === scenes.length - 1;
  const look = LOOKS[i % LOOKS.length];

  const go = (n) => {
    progress.stopAnimation();
    progress.setValue(0);
    done.current = 0;
    setAt((a) => ({ i: Math.max(0, Math.min(scenes.length - 1, n)), run: a.run + 1 }));
  };
  const play = () => {
    const ms = scenes[i].ms;
    if (!ms) return;
    Animated.timing(progress, { toValue: 1, duration: ms * (1 - done.current), easing: Easing.linear, useNativeDriver: false })
      .start(({ finished }) => { if (finished) go(i + 1); });
  };
  const pause = () => progress.stopAnimation((v) => { done.current = v; });
  useEffect(() => { play(); return () => progress.stopAnimation(); }, [at.run]);

  return (
    <View style={st.root}>
      <View style={{ width: w, height, overflow: 'hidden', backgroundColor: LOOKS[(i + LOOKS.length - 1) % LOOKS.length].bg[0] }}>
        <Backdrop key={`bg${at.run}`} look={look} w={w} h={height} year={year} />
        {last && <Confetti w={w} h={height} />}
        <View key={at.run} style={st.scene} pointerEvents="none">{scenes[i].render(look)}</View>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPressIn={() => { pressedAt.current = Date.now(); pause(); }}
          onPressOut={play}
          onPress={(e) => {
            if (Date.now() - pressedAt.current > 250) return; // that was a hold to pause
            const x = e.nativeEvent.pageX - (width - w) / 2;
            if (x < w / 3) go(i - 1); else if (!last) go(i + 1);
          }}
        />
        <View style={st.top} pointerEvents="box-none">
          <View style={{ flexDirection: 'row' }}>
            {scenes.map((_, k) => (
              <View key={k} style={st.seg}>
                <Animated.View style={{ height: 3, backgroundColor: '#fff', width: k < i || (k === i && last) ? '100%' : k === i ? progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) : '0%' }} />
              </View>
            ))}
          </View>
          <Pressable onPress={onClose} hitSlop={14} style={st.close}><Text style={st.closeT}>✕</Text></Pressable>
        </View>
        {last && (
          <View style={st.end}>
            <Pressable onPress={() => go(0)} style={st.btn}><Text style={st.btnT}>↻ Watch again</Text></Pressable>
            <Pressable onPress={onClose} style={[st.btn, { backgroundColor: '#fff' }]}><Text style={[st.btnT, { color: '#111' }]}>Done</Text></Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

export default function Wrapped({ year, tracks, onClose }) {
  if (year == null) return null;
  return (
    <Modal hardwareAccelerated statusBarTranslucent visible animationType="fade" onRequestClose={onClose}>
      <Story key={year} year={year} tracks={tracks} onClose={onClose} />
    </Modal>
  );
}

const TOP = Platform.OS === 'android' ? StatusBar.currentHeight || 24 : Platform.OS === 'ios' ? 50 : 12;
const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000', alignItems: 'center' },
  blob: { position: 'absolute', opacity: 0.55 },
  ghost: { position: 'absolute', left: 0, fontSize: 84, fontFamily: BOLD, color: 'rgba(255,255,255,0.08)' },
  scene: { flex: 1, justifyContent: 'center', paddingHorizontal: 26, paddingTop: TOP + 30, paddingBottom: 70 },
  center: { alignItems: 'center', marginVertical: 14 },
  kick: { color: '#fff', fontSize: 24, fontWeight: '800', textAlign: 'center', marginBottom: 10 },
  huge: { fontSize: 72, fontFamily: BOLD, textAlign: 'center' },
  yearBig: { color: '#fff', fontSize: 110, fontFamily: BOLD, textAlign: 'center' },
  big: { fontSize: 44, fontFamily: BOLD, textAlign: 'center' },
  mid: { color: '#fff', fontSize: 30, fontFamily: BOLD, textAlign: 'center' },
  line: { color: 'rgba(255,255,255,0.92)', fontSize: 17, fontWeight: '600', textAlign: 'center', marginTop: 10 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', height: 180, marginTop: 22 },
  barCol: { flex: 1, alignItems: 'center' },
  bar: { width: 16, borderRadius: 8 },
  barL: { color: '#fff', fontSize: 12, marginTop: 6 },
  record: { backgroundColor: '#0c0c10', borderWidth: 6, borderColor: '#222230', alignItems: 'center', justifyContent: 'center' },
  hole: { position: 'absolute', width: 14, height: 14, borderRadius: 7, backgroundColor: '#fff' },
  rank: { flexDirection: 'row', alignItems: 'center', marginTop: 14 },
  rankN: { width: 36, fontSize: 30, fontFamily: BOLD },
  rankT: { color: '#fff', fontSize: 18, fontWeight: '800' },
  rankS: { color: 'rgba(255,255,255,0.75)', fontSize: 13, marginTop: 2 },
  card: { backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 24, padding: 18 },
  cardHead: { color: '#fff', fontSize: 18, fontFamily: BOLD, textAlign: 'center' },
  cardL: { color: 'rgba(255,255,255,0.6)', fontSize: 12, marginTop: 10 },
  cardT: { color: '#fff', fontSize: 14, fontWeight: '700', marginTop: 2 },
  top: { position: 'absolute', top: TOP, left: 10, right: 10 },
  seg: { flex: 1, height: 3, marginHorizontal: 2, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.3)', overflow: 'hidden' },
  close: { alignSelf: 'flex-end', marginTop: 10, marginRight: 4 },
  closeT: { color: '#fff', fontSize: 22, fontWeight: '800' },
  end: { position: 'absolute', bottom: 24, left: 20, right: 20, flexDirection: 'row', justifyContent: 'space-between' },
  btn: { paddingVertical: 12, paddingHorizontal: 22, borderRadius: 24, backgroundColor: 'rgba(0,0,0,0.5)' },
  btnT: { color: '#fff', fontWeight: '800' },
});
