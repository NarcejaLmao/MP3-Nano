// Metro config. Android builds use Expo's defaults unchanged.
//
// The desktop (Linux) app is the same React Native code exported for the web and shown in Electron. The four
// native-only modules below have no web version, so for the web build only they are swapped for the desktop
// stand-ins in desktop/shims/ (same API, backed by the Electron main process and an HTML audio element).
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const config = getDefaultConfig(__dirname);

const SHIMS = {
  'expo-file-system': 'expo-file-system.js',
  'expo-document-picker': 'expo-document-picker.js',
  'expo-intent-launcher': 'expo-intent-launcher.js',
  'react-native-track-player': 'react-native-track-player.js',
};

const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && SHIMS[moduleName]) {
    return { type: 'sourceFile', filePath: path.join(__dirname, 'desktop', 'shims', SHIMS[moduleName]) };
  }
  return (upstream || context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
