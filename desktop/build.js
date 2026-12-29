#!/usr/bin/env node
'use strict';
// Builds the Linux desktop app: an AppImage and a .tar.gz, for aarch64 by default.
//
//   npm run desktop:dist                      aarch64 (arm64)   -> release/MP3-Nano-v<ver>-linux-aarch64.{AppImage,tar.gz}
//   MP3NANO_ARCH=x64 npm run desktop:dist     x86_64            -> release/MP3-Nano-v<ver>-linux-x86_64.{AppImage,tar.gz}
//   node desktop/build.js --skip-web          reuse an existing dist-web/ instead of exporting the UI again
//
// Works on any Linux machine, including an x86_64 one building for aarch64 (nothing here runs the target binary).
// Needs `npm install` to have been run, and `tar` (GNU).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const ARCH = process.env.MP3NANO_ARCH || 'arm64';
const WIN = process.argv.includes('--win'); // portable .exe instead of the Linux files
const LABEL = { arm64: WIN ? 'arm64' : 'aarch64', x64: WIN ? 'amd64' : 'x86_64' }[ARCH];
if (!LABEL) { console.error(`MP3NANO_ARCH must be arm64 or x64, got '${ARCH}'`); process.exit(1); }
const skipWeb = process.argv.includes('--skip-web');

function run(cmd, args, env = {}) {
  console.log(`\n> ${[cmd, ...args].join(' ')}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${cmd} ${args[0] || ''} failed (exit ${r.status})`);
}
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });

try {
  // 1. the UI: the same React Native code, exported for the web
  const web = path.join(root, 'dist-web');
  if (!skipWeb) {
    rm(web);
    run('npx', ['expo', 'export', '--platform', 'web', '--output-dir', 'dist-web'], { CI: '1', EXPO_NO_TELEMETRY: '1' });
  }
  if (!fs.existsSync(path.join(web, 'index.html'))) throw new Error('dist-web/index.html is missing: the UI export did not produce a page');

  // 2. a small app folder holding only what the desktop app needs (no Android / React Native packages)
  const stage = path.join(root, 'build', 'desktop-app');
  const resources = path.join(root, 'build', 'resources');
  rm(path.join(root, 'build'));
  fs.mkdirSync(stage, { recursive: true });
  fs.mkdirSync(resources, { recursive: true });
  for (const f of ['main.js', 'preload.js']) fs.copyFileSync(path.join(__dirname, f), path.join(stage, f));
  fs.cpSync(web, path.join(stage, 'dist-web'), { recursive: true });
  fs.copyFileSync(path.join(root, 'assets', 'icon.png'), path.join(stage, 'icon.png'));
  fs.copyFileSync(path.join(root, 'assets', 'icon.png'), path.join(resources, 'icon.png'));
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({
    name: 'mp3-nano',
    version: pkg.version,
    description: pkg.description,
    author: pkg.author,
    homepage: pkg.homepage,
    license: pkg.license,
    main: 'main.js',
  }, null, 2));

  if (WIN) {
    rm(path.join(root, 'release'));
    run('npx', ['electron-builder', '--config', 'electron-builder.config.js', '--win', 'portable', `--${ARCH}`, '--publish', 'never'], { MP3NANO_ARCH_LABEL: LABEL });
    console.log(`\nBuilt: release/MP3-Nano-v${pkg.version}-windows-${LABEL}.exe`);
    process.exit(0);
  }

  // 3. AppImage (+ the unpacked app folder the tar.gz is made from)
  rm(path.join(root, 'release'));
  run('npx', ['electron-builder', '--config', 'electron-builder.config.js', '--linux', 'AppImage', 'dir', `--${ARCH}`, '--publish', 'never'], { MP3NANO_ARCH_LABEL: LABEL });

  // 4. tar.gz: one folder named after the release, so extracting never spills files into the current directory
  const unpacked = [`linux-${ARCH}-unpacked`, 'linux-unpacked'].map((n) => path.join(root, 'release', n)).find((p) => fs.existsSync(p));
  if (!unpacked) throw new Error('electron-builder did not leave an unpacked app folder in release/');
  const top = `MP3-Nano-v${pkg.version}-linux-${LABEL}`;
  const tmp = path.join(root, 'release', '.tar-stage');
  rm(tmp);
  fs.mkdirSync(tmp, { recursive: true });
  run('cp', ['-a', unpacked, path.join(tmp, top)]);
  fs.writeFileSync(path.join(tmp, top, 'README.txt'), `MP3 Nano ${pkg.version} for Linux (${LABEL})\n\nRun ./mp3-nano in this folder. It needs no installation.\nYour library is stored in ~/.config/mp3-nano.\n`);
  const tar = path.join('release', `${top}.tar.gz`);
  run('tar', ['--owner=0', '--group=0', '--numeric-owner', '-czf', tar, '-C', path.join('release', '.tar-stage'), top]);
  rm(tmp);

  console.log('\nBuilt:');
  for (const f of fs.readdirSync(path.join(root, 'release')).filter((n) => /\.(AppImage|tar\.gz)$/.test(n))) {
    console.log(`  release/${f}  (${(fs.statSync(path.join(root, 'release', f)).size / 1048576).toFixed(1)} MB)`);
  }
} catch (e) {
  console.error(`\nBuild failed: ${e.message}`);
  process.exit(1);
}
