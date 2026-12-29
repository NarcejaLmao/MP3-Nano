'use strict';
// Packaging for the Linux desktop app (see desktop/build.js, which stages build/desktop-app first).
// Only the two targets below are made here; the .tar.gz is assembled by desktop/build.js from the unpacked folder.
const path = require('path');

// electron-builder does not expand ${env.X} in artifactName, so the arch label is resolved here in Node.
// desktop/build.js sets MP3NANO_ARCH_LABEL (aarch64 or x86_64) before calling electron-builder.
const archLabel = process.env.MP3NANO_ARCH_LABEL || 'aarch64';

module.exports = {
  appId: 'com.mp3player.nano',
  productName: 'MP3 Nano',
  executableName: 'mp3-nano',
  // the packaged app is just the exported UI + the Electron shell, kept in its own folder with its own package.json
  // so none of the React Native / Android dependencies are bundled into it
  directories: { app: 'build/desktop-app', output: 'release', buildResources: 'build/resources' },
  npmRebuild: false,
  asar: true,
  afterPack: path.join(__dirname, 'desktop', 'afterPack.js'),
  linux: {
    category: 'AudioVideo',
    icon: 'icon.png',
    synopsis: 'Offline MP3 player',
    description: 'A lightweight, offline music player with playlists, favorites, lyrics and listening stats.',
    maintainer: 'Narceja <noreply@github.com>',
    desktop: {
      Name: 'MP3 Nano',
      Comment: 'Offline music player',
      Keywords: 'music;player;mp3;audio;',
      StartupWMClass: 'MP3 Nano',
    },
  },
  // Windows: one portable .exe per architecture, no installer
  win: { target: 'portable', icon: 'icon.png' },
  portable: { artifactName: `MP3-Nano-v\${version}-windows-${archLabel}.\${ext}` },
  appImage: { artifactName: `MP3-Nano-v\${version}-linux-${archLabel}.\${ext}` },
};
