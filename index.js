import './desktopInit'; // desktop only (does nothing on Android): must run before anything that uses the network
import { registerRootComponent } from 'expo';
import TrackPlayer from 'react-native-track-player';
import App from './App';
import { startTracking } from './stats';

registerRootComponent(App);
startTracking();
TrackPlayer.registerPlaybackService(() => require('./service'));
