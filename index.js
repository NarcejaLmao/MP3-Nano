import { registerRootComponent } from 'expo';
import TrackPlayer from 'react-native-track-player';
import App from './App';
import { startTracking } from './stats';

registerRootComponent(App);
startTracking();
TrackPlayer.registerPlaybackService(() => require('./service'));
