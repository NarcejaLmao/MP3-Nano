'use strict';
// electron-builder hook (Linux): puts a tiny launcher in front of the real Electron binary.
//
// Chromium's sandbox needs either a setuid "chrome-sandbox" helper (impossible inside an AppImage or an extracted
// tar.gz, which are not root-owned) or unprivileged user namespaces (switched off on some distros). Without one of
// them the app refuses to start. The launcher turns the sandbox off only when the helper is not set up, so the app
// starts everywhere, and a system that did install the helper properly keeps the sandbox on.
const fs = require('fs');
const path = require('path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') return;
  const name = context.packager.executableName || context.packager.appInfo.productFilename;
  const bin = path.join(context.appOutDir, name);
  const real = `${bin}.bin`;
  fs.renameSync(bin, real);
  fs.writeFileSync(bin, `#!/bin/sh
# MP3 Nano launcher
HERE="$(dirname "$(readlink -f "$0")")"
if [ -u "$HERE/chrome-sandbox" ] && [ "$(stat -c %U "$HERE/chrome-sandbox" 2>/dev/null)" = "root" ]; then
  exec "$HERE/${name}.bin" "$@"
fi
exec "$HERE/${name}.bin" --no-sandbox "$@"
`, { mode: 0o755 });
};
