import * as FileSystem from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import Constants from 'expo-constants';

// In-app updater: looks at the newest GitHub release, and if it has an .apk and a higher
// version than the installed app, offers to download it and hand it to the package installer.

export const REPO = 'NarcejaLmao/MP3-Nano';
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
export const CURRENT = (Constants.expoConfig && Constants.expoConfig.version) || (Constants.manifest && Constants.manifest.version) || "0.0.0";

const parse = (v) => String(v || '').replace(/^[^\d]*/, '').split(/[.\-+]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
export const isNewer = (a, b) => {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
};

const timed = async (url, opts = {}, ms = 12000) => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(timer); }
};

// Primary path: the GitHub API. Picks the highest-version, non-draft, non-prerelease release that has an .apk.
async function viaApi() {
  const r = await timed(`https://api.github.com/repos/${REPO}/releases?per_page=30`, { headers: { Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache' } });
  if (!r.ok) return { status: r.status };
  const list = await r.json();
  let best = null;
  for (const j of Array.isArray(list) ? list : []) {
    if (j.draft || j.prerelease) continue;
    const apk = (j.assets || []).find((a) => /\.apk$/i.test(a.name) && (!a.state || a.state === 'uploaded'));
    if (!apk) continue;
    const version = String(j.tag_name || j.name || '');
    if (!best || isNewer(version, best.version)) best = { j, apk, version };
  }
  if (!best) return { status: 200, empty: !(Array.isArray(list) && list.length), version: Array.isArray(list) && list[0] ? String(list[0].tag_name || '') : '' };
  const { j, apk, version } = best;
  return { status: 200, rel: { version, notes: j.body || '', page: j.html_url || RELEASES_URL, url: apk.browser_download_url, size: apk.size, name: apk.name } };
}

// Fallback: no API (so no rate limit): follow github.com/<repo>/releases/latest and read the release page.
async function viaWeb() {
  const r = await timed(`https://github.com/${REPO}/releases/latest`, { headers: { 'Cache-Control': 'no-cache' } });
  if (!r.ok) return { status: r.status };
  const m = String(r.url || '').match(/\/releases\/tag\/([^/?#]+)/);
  if (!m) return { status: 200, empty: true };
  const tag = decodeURIComponent(m[1]);
  const h = await timed(`https://github.com/${REPO}/releases/expanded_assets/${encodeURIComponent(tag)}`);
  const html = h.ok ? await h.text() : '';
  const a = html.match(/href="([^"]+\/releases\/download\/[^"]+\.apk)"/i);
  if (!a) return { status: 200, version: tag };
  const href = a[1].replace(/&amp;/g, '&');
  const url = href.startsWith('http') ? href : 'https://github.com' + href;
  return { status: 200, rel: { version: tag, notes: '', page: r.url, url, size: 0, name: decodeURIComponent(url.split('/').pop()) } };
}

export async function checkForUpdate() {
  let res = null, apiErr = null;
  try { res = await viaApi(); } catch (e) { apiErr = e; }
  if (!res || !res.rel) {
    // API failed, was rate limited, or found nothing usable: try the plain website before giving up.
    try { const w = await viaWeb(); if (w.rel || !res) res = w; } catch (e) { if (!res) throw apiErr || e; }
  }
  if (res.rel) return { ...res.rel, available: isNewer(res.rel.version, CURRENT) };
  if (res.status === 404) return { available: false, none: true, status: 404 };
  if (res.status !== 200) throw new Error(`GitHub answered ${res.status}`);
  return { available: false, none: !!res.empty, version: res.version || '' };
}

// Downloads the APK into the cache folder, then opens it in Android's package installer.
export async function downloadAndInstall(update, onProgress) {
  const dest = FileSystem.cacheDirectory + 'MP3Nano-update.apk';
  await FileSystem.deleteAsync(dest, { idempotent: true });
  const dl = FileSystem.createDownloadResumable(update.url, dest, {}, (p) => {
    const total = p.totalBytesExpectedToWrite > 0 ? p.totalBytesExpectedToWrite : (update.size || 0);
    if (total > 0 && onProgress) onProgress(Math.min(1, p.totalBytesWritten / total));
  });
  const res = await dl.downloadAsync();
  if (!res || res.status !== 200) throw new Error('Download failed' + (res ? ` (HTTP ${res.status})` : ''));
  if (onProgress) onProgress(1);
  const uri = await FileSystem.getContentUriAsync(res.uri);
  await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
    data: uri,
    flags: 1, // FLAG_GRANT_READ_URI_PERMISSION
    type: 'application/vnd.android.package-archive',
  });
}
