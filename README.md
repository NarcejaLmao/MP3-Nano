# 🎵 MP3 Nano 🎵

A lightweight, offline MP3 player for Android, Linux and Windows with a dark glass-style UI. Add songs or whole folders from your phone or computer, and play them with background playback, lock-screen controls, playlists, favorites and listening stats. No account, no ads, no internet needed to listen (lyrics lookup and update checks use it when available).

Built with [Expo](https://expo.dev) (React Native) and [react-native-track-player](https://github.com/doublesymmetry/react-native-track-player). The Linux and Windows apps are the same React Native UI exported for the web and shown in [Electron](https://www.electronjs.org), with an audio engine, file access and dialogs of its own (see [Desktop apps](#desktop-apps)).

## Features

- **Local library**: pick individual audio files or add folders (subfolders included). Saved folders are re-scanned and new songs are added automatically.
- **No duplicates**: the same song can't be added twice, whether by picking files, adding overlapping folders, or folder auto-sync. Playlists can't hold a song twice or share a name.
- **Background playback**: keeps playing with the screen off, with notification, lock-screen and headset button controls (play, pause, next, previous, seek). On desktop, system media controls and media keys.
- **Tag reading**: title, artist, album, release year, lyrics and cover art are read from ID3v2.3 / v2.4 tags. Files without them are listed by file name. The app imports MP3, M4A, AAC, WAV, FLAC, OGG, OGA, Opus, WMA, AMR and MKA files.
- **Browse your way**: tabs for All, Favorites, Albums, Artists, Folders and Playlists, with search and sorting by title, artist, album, release date or date added (the choices depend on the list). Long-press and choose Reorder to drag things into your own order.
- **Featured artists**: a song credited to "A feat. B" is listed under both artists.
- **Playlists**: create, rename and delete playlists. Long-press a song to play it next, add it to a playlist, see its lyrics, favorite it or remove it from the library.
- **Queue**: the **Queue** button shows what is playing, songs you chose with *Play next*, and what comes after. Tap a song to play it, or remove it with ✕.
- **Playback controls**: shuffle, repeat (off / all / one), playback speed (0.75x to 2x) and a sleep timer (15, 30 or 60 minutes).
- **Lyrics**: the **Lyrics** button shows lyrics from the song's tags or found online on [LRCLIB](https://lrclib.net), a free public lyrics database. Timed lyrics follow the song line by line, and tapping a line jumps to it. Songs without lyrics are looked up in the background, and again after 30 days if nothing was found. For songs with plain embedded lyrics, opening them also looks for a timed version. Only the title, artist, album and length are sent. Turn it off in Settings > Find missing lyrics online.
- **Themes**: the default look, a solid color, a gradient, your own image (with crop and zoom), or colors that follow the current song's cover (Settings > Theme).
- **Resume where you left off**: remembers the last song and position, even after the app is closed.
- **Listening stats**: total, today, last 7 and 30 days, streaks, best day, top songs and artists, and a page for each year with top albums. Only time when audio is actually playing is counted. Songs with the same title and artist share one entry; songs with no artist tag are never merged.
- **MP3 Nano Wrapped**: an animated recap of your year, available from December 25 to January 3 in Settings and Listening stats. It opens by itself once if you have at least 10 minutes of listening that year.
- **Backup and restore**: automatic rotating backups (optionally to a folder that survives uninstalling), export to a file, merge or replace restore with a built-in undo, and playlists that fill themselves in as you re-add songs (Settings > Backup).
- **In-app updates**: checks this repository's GitHub releases shortly after start (or from Settings > Check for updates) and offers to download a newer version.

## Backup and restore

Settings > **Backup** has four parts.

**Automatic backups** (on by default). The app keeps a rotating set of snapshots of your playlists, favorites, listening stats and preferences inside its own storage: one is taken shortly after the app starts, whenever you leave the app after something changed (at most every 3 hours), and at least weekly so your stats stay fresh. A blank backup is never written, so good copies are never pushed out by an empty one. Tap **Automatic backups** to back up now or to restore any snapshot.

Those snapshots live in the app's private storage, so they disappear if you uninstall the app or clear its data. For real protection choose **Also save to a folder…**: the same snapshots are then also written (and read back to check them) to a folder you pick, the latest 10 are kept, and that folder survives uninstalling. If the folder becomes unavailable the app shows a warning on the Automatic backups row.

**Export backup** saves a one-off `mp3-nano-backup-<date>.json` file to a folder you choose.

**Restore from backup** loads such a file, or any automatic snapshot, and asks how:

- **Merge** adds the backup to what you have: playlists with the same name are combined, favorites are added, and for listening stats the larger figure per day and per song wins, so restoring your own backup never double counts. Preferences are left alone.
- **Replace** swaps your playlists, favorites, stats and preferences for the backup.

Safety features:

- **Undo**: before any restore the app saves a copy of your current data. It appears as a **Before restore** entry in Automatic backups (the last 3 are kept).
- **Checksum**: backups carry a checksum, so a damaged or truncated file is rejected instead of silently restoring garbage. Older backups without one are still accepted.
- **Smarter matching**: songs are matched by file name and size first, then by title and artist, so a renamed, re-tagged or re-encoded file still lines up. The app tells you how many were matched this way.
- **Songs not added yet**: entries for songs you don't have are kept (for up to 60 days) and filled into your playlists and favorites automatically as soon as you add those songs, so you can restore first and add your music afterwards. Only playlists that still exist are filled in, so one you deleted doesn't come back. They show as **Songs waiting from backup** and can be forgotten there.

Backups contain playlists, favorites, listening stats and preferences (repeat mode, speed, sort order, folder auto-add). Your songs are **not** included, and neither are your saved folders (their names are recorded for reference only), since folder permissions can't be carried to another install. Your theme and custom drag order of folders, albums, artists, favorites and the songs inside them are not included either. On a new phone: add your music, then restore.

Android doesn't let apps save into the top-level Downloads folder, so choose another folder such as Documents.

## Download

Grab the latest build from the [Releases page](https://github.com/NarcejaLmao/MP3-Nano/releases).

| Platform | File | How to use it |
| --- | --- | --- |
| Android | `MP3-Nano-v<version>.apk` | Open it on your phone to install. Android will ask you to allow installs from your browser or file manager the first time. |
| Windows x86_64 | `MP3-Nano-v<version>-windows-amd64.exe` | Portable: just run it. The file isn't code-signed, so Windows may warn you first. |
| Windows arm64 | `MP3-Nano-v<version>-windows-arm64.exe` | Same, for ARM PCs. |
| Linux x86_64 | `MP3-Nano-v<version>-linux-x86_64.AppImage` | `chmod +x` it and run it. No installation. |
| Linux x86_64 | `MP3-Nano-v<version>-linux-x86_64.tar.gz` | Extract it and run `./mp3-nano` inside the folder. |
| Linux aarch64 (arm64) | `MP3-Nano-v<version>-linux-aarch64.AppImage` | `chmod +x` it and run it. No installation. |
| Linux aarch64 (arm64) | `MP3-Nano-v<version>-linux-aarch64.tar.gz` | Extract it and run `./mp3-nano` inside the folder. |

iOS is not supported.

## Desktop apps

The Linux and Windows apps have the same screens and features as the Android app. What differs:

- **Adding music**: *Add songs* opens a normal file dialog and *Add folder* a folder dialog. Songs are copied into the app's own storage (on filesystems that support it the copy is instant and uses no extra space), exactly as on Android. Saved folders are re-scanned automatically.
- **Playback**: uses the system's audio through Chromium (MP3, AAC/M4A, FLAC, WAV, Ogg Vorbis and Opus play; WMA does not). It shows up in your system's media controls (MPRIS on Linux) and responds to media keys, and keeps playing when the window is minimised.
- **Long-press** is a click and hold with the mouse.
- **Backups and settings** work the same way; the "backup folder" is any folder you pick. Your data is stored in `~/.config/mp3-nano` on Linux and `%APPDATA%\mp3-nano` on Windows.
- **Updates**: when started as an AppImage the app replaces itself with the new AppImage (restart it afterwards). From a tar.gz, or on Windows, it saves the new file to your Downloads folder.
- **Sandbox (Linux)**: AppImages and extracted tar.gz files can't carry the setuid helper Chromium's sandbox needs, so the launcher starts the app with Chromium's sandbox off unless that helper is installed. The app only loads its own interface, your music and the two web services it uses (GitHub for updates, LRCLIB for lyrics).

## Building from source

### Requirements

- Node.js 20
- JDK 17 and the Android SDK (for local Android builds)
- Linux with GNU `tar` (for the desktop builds), plus Wine for the Windows build

### Run in development

Because the app uses `react-native-track-player`, which contains native code, it **cannot run in Expo Go**. Generate the native project and run a development build instead:

```bash
npm install
npx expo prebuild --platform android
npx expo run:android
```

### Build a release APK locally

```bash
npm install
npx expo prebuild --platform android --no-install
cd android
./gradlew assembleRelease
```

The APK is written to `android/app/build/outputs/apk/release/`.

### Run the desktop app in development

```bash
npm install
npm run desktop     # exports the UI to dist-web/ and starts Electron
```

### Building the desktop apps

```bash
npm install
npm run desktop:dist                      # aarch64 (arm64)
MP3NANO_ARCH=x64 npm run desktop:dist     # x86_64
npm run desktop:dist:win                  # Windows arm64
MP3NANO_ARCH=x64 npm run desktop:dist:win # Windows amd64
```

This writes `release/MP3-Nano-v<version>-linux-<aarch64|x86_64>.AppImage` and `.tar.gz`, or `release/MP3-Nano-v<version>-windows-<amd64|arm64>.exe`. Each build empties `release/` first, so copy out what you want to keep. It can build for aarch64 on an x86_64 machine; nothing in the build runs the target program. Use `node desktop/build.js --skip-web` to reuse an earlier `dist-web/` export.

## Building with GitHub Actions

Both workflows are manual. Open the **Actions** tab, pick a workflow and press **Run workflow**. Each one builds the Android **APK**, the Linux **AppImage** and **tar.gz** (x86_64 and aarch64) and the Windows **.exe** (amd64 and arm64), in separate jobs that run side by side.

| Workflow | What it does |
| --- | --- |
| **Build & Release (APK, AppImage, tar.gz)** (`build-apk.yml`) | Asks you to enter a version (e.g. `1.2.0`), builds all seven files and publishes them together as a GitHub release tagged `v1.2.0`, with the commits since the last release in the notes. The in-app updaters pick this up. |
| **Build APK, AppImage, tar.gz (no release)** (`build-apk-no-release.yml`) | Builds the same seven files and uploads them as downloadable artifacts on the run page. Nothing is published. Good for testing. |

You type the version when you run either workflow. It must look like `1.2.0` (a leading `v` is fine), and the release workflow fails if that tag already exists. The version is written into `app.json` and `package.json` by [`scripts/set-version.js`](scripts/set-version.js), so all the builds report the same version. Use a higher version than the last release: the Android `versionCode` is derived from it, so a lower one won't install over the previous build.

The desktop builds run on the normal x86_64 runner and cross-build for arm64 and Windows, so no other runners are needed.

## How the updater works

Shortly after start, and when you press Check for updates, the app asks the GitHub API for this repo's releases and picks the highest-versioned, non-draft, non-prerelease release that has a file for this device attached: the `.apk` on Android, the `-linux-aarch64.AppImage` (or `-linux-aarch64.tar.gz` when not running as an AppImage) on Linux, and the `-windows-amd64.exe` or `-windows-arm64.exe` on Windows. If that version is newer than the installed one, it offers to download it: on Android it hands the APK to the package installer, on Linux it replaces the running AppImage or saves the tar.gz to Downloads, and on Windows it saves the .exe to Downloads. If the API is unavailable or rate limited, it falls back to reading the public release page.

The repository is set in one place, `REPO` in [`updater.js`](updater.js). If you fork the project, change it there.

## Project structure

| File | Purpose |
| --- | --- |
| `App.js` | Most of the UI: library, player, queue, lyrics, stats, settings and tag reading |
| `theme.js` | Themes, color picker and image cropper |
| `wrapped.js` | The MP3 Nano Wrapped recap |
| `artists.js` | Splits "A feat. B" into separate artists |
| `order.js` | Sorting and custom drag order |
| `storage.js` | Crash-safe JSON reading and writing |
| `index.js` | Entry point; registers the app, stats tracking and the playback service |
| `service.js` | Background playback service (notification, lock screen and headset buttons) |
| `resume.js` | Saves and restores the last song and position |
| `stats.js` | Listening statistics |
| `statsmerge.js` | Keeps one stats entry per song (same title + artist), merging duplicates |
| `lyrics.js` | Reads embedded lyrics (ID3 `USLT` frames), handles timed lyrics and looks missing ones up on LRCLIB |
| `dedupe.js` | Duplicate detection for imports, and cleanup of the saved library |
| `backup.js` | Builds, validates (checksum), matches and applies backup files; merge/replace and pending items |
| `autobackup.js` | Automatic snapshots inside the app and in a chosen folder, plus the pre-restore safety copy |
| `updater.js` | GitHub release check, then APK install (Android) or desktop update |
| `alert.js`, `appstate.js` | Alerts and app-visibility events: React Native's on Android, native dialogs and window visibility on desktop (`*.web.js`) |
| `desktopInit.js`, `desktopInit.web.js` | Desktop only (`.web.js`): routes internet requests through the Electron main process |
| `metro.config.js` | Swaps the four Android-only modules for the desktop versions in the web/Electron build |
| `desktop/main.js`, `desktop/preload.js` | Electron shell: window, file access, dialogs, network, self-update |
| `desktop/shims/` | Desktop versions of `react-native-track-player` (HTML audio + media keys), `expo-file-system`, `expo-document-picker` and `expo-intent-launcher` |
| `desktop/build.js`, `electron-builder.config.js`, `desktop/afterPack.js` | Builds the Linux and Windows apps |
| `scripts/set-version.js` | Writes a release version into `app.json` and `package.json` |
| `app.json` | Expo config (name, package ID, permissions, icons, web export) |
| `.github/workflows/` | Build workflows for all platforms |

## Permissions (Android)

| Permission | Why |
| --- | --- |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `WAKE_LOCK` | Keep music playing in the background |
| `POST_NOTIFICATIONS` | Show the playback notification |
| `VIBRATE` | Small haptic feedback on some buttons |
| `REQUEST_INSTALL_PACKAGES` | Install updates downloaded by the in-app updater |

## Credits

- Font: [Montserrat](https://github.com/JulietaUla/Montserrat.git), licensed under the SIL Open Font License (see `assets/fonts/OFL-Montserrat.txt`).
- Lyrics lookup: [LRCLIB](https://lrclib.net).

## License

See [LICENSE](LICENSE) (MIT).
