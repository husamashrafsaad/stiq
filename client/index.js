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

AppRegistry.registerComponent(appName, () => App);
