# 🎵 MP3 Nano 🎵

A lightweight, offline MP3 player for Android with a dark glass-style UI. Add songs or whole folders from your phone, and play them with background playback, lock-screen controls, playlists, favorites and listening stats. No account, no ads, no internet needed to listen.

Built with [Expo](https://expo.dev) (React Native) and [react-native-track-player](https://github.com/doublesymmetry/react-native-track-player).

## Features

- **Local library**: pick individual audio files or add folders (subfolders included). Saved folders are re-scanned and new songs are added automatically.
- **No duplicates**: the same song can't be added twice, whether by picking files, adding overlapping folders, or folder auto-sync. Playlists can't hold a song twice or share a name.
- **Background playback**: keeps playing with the screen off, with notification, lock-screen and headset button controls (play, pause, next, previous, seek).
- **Tag reading**: title, artist, album and embedded cover art are read from ID3 tags.
- **Browse your way**: tabs for All, Favorites, Albums, Artists and Playlists, with search and optional A–Z sorting.
- **Playlists**: create, rename and delete playlists. Long-press a song to add it to a playlist, play it next, or favorite it.
- **Playback controls**: shuffle, repeat (off / all / one), playback speed (0.75x to 2x) and a sleep timer (15, 30 or 60 minutes).
- **Resume where you left off**: remembers the last song and position, even after the app is closed.
- **Listening stats**: time listened per day and per song, counted only while audio is actually playing.
- **Backup and restore**: export playlists, favorites, listening stats and preferences to a file, and restore them later or on a new phone (Settings > Backup).
- **In-app updates**: checks this repository's GitHub releases and can download and install a newer APK.

## Backup and restore

Settings > **Backup** has two options:

- **Export backup** saves a `mp3-nano-backup-<date>.json` file to a folder you choose. It contains your playlists, favorites, listening stats and preferences (repeat mode, speed, sort order, folder auto-add). Your songs are **not** included, and neither are your saved folders, since Android folder permissions can't be carried to another install.
- **Restore from backup** loads such a file and replaces your current playlists, favorites, stats and preferences.

Songs are matched by file name and size, so on a new phone add your music first (pick the files or folders again), then restore. Anything in the backup that refers to a song you don't have is skipped, and the app tells you how many; restore again after adding them to pick those up.

Android doesn't let apps save into the top-level Downloads folder, so choose another folder such as Documents.

## Download

Grab the latest APK from the [Releases page](https://github.com/NarcejaLmao/MP3-Nano/releases), then open it on your phone to install. Android will ask you to allow installs from your browser or file manager the first time.

Requires Android; iOS is not supported.

## Building from source

### Requirements

- Node.js 20
- JDK 17
- Android SDK (for local builds)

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

## Building with GitHub Actions

Both workflows are manual. Open the **Actions** tab, pick a workflow and press **Run workflow**.

| Workflow | What it does |
| --- | --- |
| **Build & Release APK** (`build-apk.yml`) | Asks you to enter a version (e.g. `1.2.0`), builds the APK and publishes it as a GitHub release tagged `v1.2.0`. The in-app updater picks this up. |
| **Build APK (no release)** (`build-apk-no-release.yml`) | Builds the APK and uploads it as a downloadable artifact on the run page. Nothing is published. Good for testing. |

For the release workflow you type the version when you run it. It must look like `1.2.0` (a leading `v` is fine), and the run fails if that tag already exists. Use a higher version than the last release: the Android `versionCode` is derived from it, so a lower one won't install over the previous build. The no-release workflow takes its version from the `major.minor` in `app.json` plus the run number.

## How the updater works

On request, the app asks the GitHub API for this repo's releases and picks the highest-versioned, non-draft, non-prerelease release that has an `.apk` attached. If that version is newer than the installed one, it offers to download the APK and hand it to Android's package installer. If the API is unavailable or rate limited, it falls back to reading the public release page.

The repository is set in one place, `REPO` in [`updater.js`](updater.js). If you fork the project, change it there.

## Project structure

| File | Purpose |
| --- | --- |
| `App.js` | The whole UI: library, now playing, playlists, settings |
| `index.js` | Entry point; registers the app, stats tracking and the playback service |
| `service.js` | Background playback service (notification, lock screen and headset buttons) |
| `resume.js` | Saves and restores the last song and position |
| `stats.js` | Listening statistics |
| `dedupe.js` | Duplicate detection for imports, and cleanup of the saved library |
| `backup.js` | Builds, validates and applies backup files |
| `updater.js` | GitHub release check, APK download and install |
| `app.json` | Expo config (name, package ID, permissions, icons) |
| `.github/workflows/` | APK build workflows |

## Permissions

| Permission | Why |
| --- | --- |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `WAKE_LOCK` | Keep music playing in the background |
| `POST_NOTIFICATIONS` | Show the playback notification |
| `VIBRATE` | Small haptic feedback on some buttons |
| `REQUEST_INSTALL_PACKAGES` | Install updates downloaded by the in-app updater |

## Credits

- Font: [Montserrat](https://github.com/JulietaUla/Montserrat.git), licensed under the SIL Open Font License (see `assets/fonts/OFL-Montserrat.txt`).
