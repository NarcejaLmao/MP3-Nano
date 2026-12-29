import React, { useEffect, useRef, useState } from 'react';
import { Image, Modal, PanResponder, Platform, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import * as FileSystem from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import jpeg from 'jpeg-js';

const FILE = FileSystem.documentDirectory + 'theme.json';
const DEF = { mode: 'default', color: '#2a4a8f', c1: '#5b2a86', c2: '#0f6b6e', img: null };
export const Surface = React.createContext(null); // panel colour for the current theme

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (a) => '#' + a.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => hex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * t));
const lum = (h) => { const [r, g, b] = rgb(h); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
// text is white, so very light picks are deepened; very dark accents are lifted
const shade = (h) => (lum(h) > 0.42 ? mix(h, '#000000', 1 - 0.42 / lum(h)) : h);
export const themeAccent = (t) => {
  const c = t.mode === 'color' ? t.color : t.mode === 'gradient' ? t.c1 : null;
  return c && (lum(c) < 0.55 ? mix(c, '#ffffff', (0.55 - lum(c)) / (1 - lum(c))) : c);
};
export const surfaceOf = (t) => (t.mode === 'color' ? mix(shade(t.color), '#000000', 0.35)
  : t.mode === 'gradient' ? mix(mix(shade(t.c1), shade(t.c2), 0.5), '#000000', 0.45)
  : t.mode === 'image' && t.img ? '#15161ce6' : null);

export function useTheme() {
  const [theme, set] = useState(DEF);
  useEffect(() => { FileSystem.readAsStringAsync(FILE).then((x) => set({ ...DEF, ...JSON.parse(x) })).catch(() => {}); }, []);
  const save = (patch) => set((old) => {
    const next = { ...old, ...patch };
    FileSystem.writeAsStringAsync(FILE, JSON.stringify(next)).catch(() => {});
    return next;
  });
  return [theme, save];
}

// shrink the cover to 16x16 and take one colour from each half, favouring vivid pixels
const cache = new Map();
// 16x16 RGBA pixels of a cover: a canvas on desktop, a tiny JPEG on Android
async function pixels(uri) {
  if (Platform.OS === 'web') {
    const img = new window.Image();
    img.src = uri; await img.decode();
    const c = document.createElement('canvas'); c.width = c.height = 16;
    const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 16, 16);
    return ctx.getImageData(0, 0, 16, 16).data;
  }
  const r = await manipulateAsync(uri, [{ resize: { width: 16, height: 16 } }], { format: SaveFormat.JPEG, base64: true });
  FileSystem.deleteAsync(r.uri, { idempotent: true }).catch(() => {});
  return jpeg.decode(Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0)), { useTArray: true }).data;
}
async function coverColors(uri) {
  const data = await pixels(uri);
  return [0, 1].map((half) => {
    const sum = [0, 0, 0]; let total = 0;
    for (let i = half * data.length / 2; i < (half + 1) * data.length / 2; i += 4) {
      const px = [data[i], data[i + 1], data[i + 2]];
      const weight = 8 + Math.max(...px) - Math.min(...px);
      px.forEach((v, k) => { sum[k] += v * weight; }); total += weight;
    }
    return hex(sum.map((v) => v / total));
  });
}

// "Song" mode is a gradient whose colours follow the current track
export function useSongTheme(theme, track, fallback) {
  const cover = theme.mode === 'song' ? track?.cover : null;
  const [found, setFound] = useState(null);
  useEffect(() => {
    if (!cover) return;
    let live = true;
    const done = (colors) => { if (live) setFound({ cover, colors }); };
    if (cache.has(cover)) done(cache.get(cover));
    else coverColors(cover).then((c) => { cache.set(cover, c); done(c); }).catch(() => done(null));
    return () => { live = false; };
  }, [cover]);
  if (theme.mode !== 'song') return theme;
  // while a new cover is being read, keep the last colours instead of flashing
  const [c1, c2] = (cover && found?.colors) || fallback;
  return { ...theme, mode: 'gradient', c1, c2 };
}

// the crop is saved as zoom + position, so the original picture is never altered
const place = (img, W, H) => {
  const k = Math.max(W / img.w, H / img.h) * img.zoom, width = img.w * k, height = img.h * k;
  return { position: 'absolute', width, height, left: (W - width) * img.x, top: (H - height) * img.y };
};

export function ThemeBackground({ theme }) {
  const [box, setBox] = useState(null);
  const { mode, img } = theme;
  if (mode === 'default') return null;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: 'hidden' }]} onLayout={(e) => setBox(e.nativeEvent.layout)}>
      {mode === 'color' && <View style={[StyleSheet.absoluteFill, { backgroundColor: shade(theme.color) }]} />}
      {mode === 'gradient' && <LinearGradient colors={[shade(theme.c1), shade(theme.c2)]} style={StyleSheet.absoluteFill} />}
      {mode === 'image' && img && box && <Image source={{ uri: img.uri }} style={place(img, box.width, box.height)} />}
      {mode === 'image' && img && <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.45)' }]} />}
    </View>
  );
}

const useDrag = (start, move) => {
  const h = useRef({}); h.current = { start, move };
  return useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: (e) => h.current.start(e.nativeEvent),
    onPanResponderMove: (e, g) => h.current.move(g),
  })).current.panHandlers;
};

const Btn = ({ label, onPress, on }) => (
  <Pressable onPress={onPress} style={[t.btn, on && { backgroundColor: '#fff' }]}><Text style={[t.btnT, on && { color: '#10111a' }]}>{label}</Text></Pressable>
);
const Sheet = ({ title, onCancel, onSave, children }) => (
  <Modal visible transparent animationType="fade" onRequestClose={onCancel}>
    <View style={t.back}><View style={t.card}>
      <Text style={t.title}>{title}</Text>
      {children}
      <View style={t.line}><Btn label="Cancel" onPress={onCancel} /><Btn label="Save" on onPress={onSave} /></View>
    </View></View>
  </Modal>
);

const D = 220;
const hsv = (h, s, v) => hex([5, 3, 1].map((n) => { const k = (n + h * 6) % 6; return 255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))); }));
const toHsv = (c) => {
  const [r, g, b] = rgb(c).map((x) => x / 255), v = Math.max(r, g, b), d = v - Math.min(r, g, b);
  const h = !d ? 0 : v === r ? ((g - b) / d + 6) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, v ? d / v : 0, v];
};

function ColorPicker({ title, value, onCancel, onSave }) {
  const [[h, s, v], setC] = useState(() => toHsv(value));
  const [code, setCode] = useState(value);
  const apply = (n) => { setC(n); setCode(hsv(...n)); };
  const at = useRef({});
  const pick = (x, y) => {
    const dx = x - D / 2, dy = y - D / 2;
    apply([(Math.atan2(dy, dx) / (2 * Math.PI) + 1) % 1, Math.min(1, Math.hypot(dx, dy) / (D / 2)), v || 1]);
  };
  const wheel = useDrag((e) => { at.current = { x: e.locationX, y: e.locationY }; pick(e.locationX, e.locationY); }, (g) => pick(at.current.x + g.dx, at.current.y + g.dy));
  const level = (x) => apply([h, s, Math.max(0, Math.min(1, x / D))]);
  const bar = useDrag((e) => { at.current = { x: e.locationX }; level(e.locationX); }, (g) => level(at.current.x + g.dx));
  const type = (x) => {
    setCode(x);
    const m = x.trim().match(/^#?([0-9a-f]{6})$/i);
    if (m) setC(toHsv('#' + m[1]));
  };
  const a = h * 2 * Math.PI;
  return (
    <Sheet title={title} onCancel={onCancel} onSave={() => onSave(hsv(h, s, v))}>
      <View style={{ width: D, height: D }} {...wheel}>
        <View pointerEvents="none" style={{ backgroundColor: '#000', borderRadius: D / 2 }}>
          <Image source={require('./assets/wheel.png')} style={{ width: D, height: D, opacity: v }} />
        </View>
        <View pointerEvents="none" style={[t.dot, { left: D / 2 + Math.cos(a) * s * D / 2 - 11, top: D / 2 + Math.sin(a) * s * D / 2 - 11, backgroundColor: hsv(h, s, v) }]} />
      </View>
      <View style={{ width: D, height: 34, marginTop: 12, justifyContent: 'center' }} {...bar}>
        <LinearGradient pointerEvents="none" colors={['#000000', hsv(h, s, 1)]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={{ height: 14, borderRadius: 7 }} />
        <View pointerEvents="none" style={[t.dot, { left: v * D - 11, top: 6, backgroundColor: hsv(h, s, v) }]} />
      </View>
      <TextInput value={code} onChangeText={type} autoCapitalize="none" autoCorrect={false} maxLength={7} style={t.input} accessibilityLabel="Color code" />
    </Sheet>
  );
}

function Cropper({ start, onCancel, onSave }) {
  const win = useWindowDimensions();
  const [img, setImg] = useState(start);
  const H = Math.min(440, win.height * 0.55), W = H * Math.min(win.width, 560) / win.height; // same shape as the app
  const ref = useRef(); ref.current = img;
  const from = useRef();
  const clamp = (n) => Math.max(0, Math.min(1, n));
  const drag = useDrag(() => { from.current = ref.current; }, (g) => {
    const f = from.current, p = place(f, W, H);
    const axis = (pos, d, spare) => (spare < -1 ? clamp(pos + d / spare) : pos);
    setImg({ ...ref.current, x: axis(f.x, g.dx, W - p.width), y: axis(f.y, g.dy, H - p.height) });
  });
  const zoom = (d) => setImg((i) => ({ ...i, zoom: Math.max(1, Math.min(4, i.zoom + d)) }));
  return (
    <Sheet title="Position image" onCancel={onCancel} onSave={() => onSave(img)}>
      <View style={{ width: W, height: H, overflow: 'hidden', borderRadius: 14 }} {...drag}>
        <Image pointerEvents="none" source={{ uri: img.uri }} style={place(img, W, H)} />
      </View>
      <View style={t.line}><Btn label="Zoom out" onPress={() => zoom(-0.2)} /><Btn label="Zoom in" onPress={() => zoom(0.2)} /></View>
    </Sheet>
  );
}

export function ThemeSettings({ theme, save, styles }) {
  const [edit, setEdit] = useState(null); // 'color' | 'c1' | 'c2'
  const [crop, setCrop] = useState(null);
  const { mode, img } = theme;
  const gallery = async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
    if (!r.canceled) { const a = r.assets[0]; setCrop({ uri: a.uri, w: a.width, h: a.height, zoom: 1, x: 0.5, y: 0.5 }); }
  };
  const keep = async (next) => {
    setCrop(null);
    if (Platform.OS !== 'web' && next.uri !== img?.uri) { // copy out of the picker's temporary cache
      const uri = FileSystem.documentDirectory + 'theme-bg-' + Date.now();
      await FileSystem.copyAsync({ from: next.uri, to: uri });
      if (img) FileSystem.deleteAsync(img.uri, { idempotent: true }).catch(() => {});
      next = { ...next, uri };
    }
    save({ img: next });
  };
  const row = (label, onPress, right) => (
    <Pressable key={label} onPress={onPress} style={styles.setRow}><Text style={styles.setL}>{label}</Text>{right}</Pressable>
  );
  const swatch = (k, label) => row(label, () => setEdit(k), <View style={[t.swatch, { backgroundColor: theme[k] }]} />);
  return (
    <View>
      <Text style={styles.setSec}>THEME</Text>
      <View style={[t.line, { paddingHorizontal: 18, marginTop: 4 }]}>
        {[['default', 'Default'], ['color', 'Solid color'], ['image', 'Image'], ['gradient', 'Gradient'], ['song', 'Song based']].map(([k, l]) => <Btn key={k} label={l} on={mode === k} onPress={() => save({ mode: k })} />)}
      </View>
      {mode === 'color' && swatch('color', 'Color')}
      {mode === 'gradient' && [swatch('c1', 'Color #1'), swatch('c2', 'Color #2')]}
      {mode === 'image' && row('Image', gallery, <Text style={styles.setV}>{img ? 'Change' : 'Choose'}</Text>)}
      {mode === 'image' && img && row('Crop and position', () => setCrop(img), <Text style={styles.setV}>›</Text>)}
      {edit && <ColorPicker title={edit === 'color' ? 'Color' : edit === 'c1' ? 'Color #1' : 'Color #2'} value={theme[edit]} onCancel={() => setEdit(null)} onSave={(c) => { save({ [edit]: c }); setEdit(null); }} />}
      {crop && <Cropper start={crop} onCancel={() => setCrop(null)} onSave={keep} />}
    </View>
  );
}

const t = StyleSheet.create({
  back: { flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', alignItems: 'center', justifyContent: 'center' },
  card: { alignItems: 'center', padding: 20, borderRadius: 22, backgroundColor: '#1b1d2a', minWidth: 290 },
  title: { color: '#fff', fontSize: 20, fontWeight: '800', marginBottom: 14 },
  line: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', marginTop: 8 },
  btn: { paddingVertical: 10, paddingHorizontal: 14, margin: 4, borderRadius: 10, backgroundColor: 'rgba(255,255,255,0.12)' },
  btnT: { color: '#fff', fontSize: 14, fontWeight: '700' },
  dot: { position: 'absolute', width: 22, height: 22, borderRadius: 11, borderWidth: 3, borderColor: '#fff' },
  input: { width: D, marginTop: 8, padding: 10, borderRadius: 10, backgroundColor: 'rgba(0,0,0,0.35)', color: '#fff', fontSize: 16, textAlign: 'center' },
  swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: 2, borderColor: '#fff' },
});
