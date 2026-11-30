#!/usr/bin/env node
// Usage: node scripts/set-version.js 1.2.0
// Writes the version into app.json (app version + Android versionCode) and package.json (the desktop app's version),
// so every build of one release reports the same version. Used by the GitHub workflows.
const fs = require('fs');
const path = require('path');

const v = String(process.argv[2] || '').replace(/^v/, '').trim();
if (!/^\d+\.\d+\.\d+$/.test(v)) {
  console.error(`Version must look like 1.2.0, got '${process.argv[2] || ''}'`);
  process.exit(1);
}
const [major, minor, patch] = v.split('.').map((n) => parseInt(n, 10) || 0);
const root = path.join(__dirname, '..');

const appPath = path.join(root, 'app.json');
const app = JSON.parse(fs.readFileSync(appPath, 'utf8'));
app.expo.version = v;
app.expo.android = { ...(app.expo.android || {}), versionCode: major * 1000000 + minor * 10000 + patch };
fs.writeFileSync(appPath, JSON.stringify(app, null, 2) + '\n');

const pkgPath = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
pkg.version = v;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

console.log(`Version set to ${v} (versionCode ${app.expo.android.versionCode})`);
