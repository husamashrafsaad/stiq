/**
 * Entry point. Registers the root component with React Native.
 *
 * polyfills must be the first import so Babel's require() hoisting
 * puts it before any library that uses TextDecoder/TextEncoder.
 */
import './src/polyfills';
import {AppRegistry} from 'react-native';
import App from './App';
import {name as appName} from './app.json';
import {runBackgroundSync} from './src/background/syncTask';
import {installTextDefaults} from './src/ui/typography';
import {installStiqAlert} from './src/ui/StiqAlert';

// Pin Inter + kill Android's includeFontPadding on every <Text>/<TextInput> before any UI
// renders, so vertical rhythm matches the design's CSS line-box model app-wide.
installTextDefaults();

// Reroute every Alert.alert(...) through the STIQ-themed dialog (StiqAlertHost) instead of the
// bare native OS box, app-wide, before any alert can fire. Zero per-call-site changes needed.
installStiqAlert();

AppRegistry.registerComponent(appName, () => App);

// Headless task: WorkManager fires StiqSyncService which triggers this task in a
// background JS context (no UI). Connects Tor, drains relay to EOSE, persists, disconnects.
AppRegistry.registerHeadlessTask('StiqBackgroundSync', () => runBackgroundSync);
