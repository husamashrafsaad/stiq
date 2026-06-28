// Jest environment shims for React Native native modules that have no native
// backing under Jest and would otherwise throw at import time.

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

jest.mock('@react-native-clipboard/clipboard', () => ({
  __esModule: true,
  default: {
    getString: jest.fn(() => Promise.resolve('')),
    setString: jest.fn(),
  },
}));

jest.mock('react-native-webview', () => {
  const React = require('react');
  const {View} = require('react-native');
  return {
    __esModule: true,
    WebView: props => React.createElement(View, props, props && props.children),
  };
});

// @notifee/react-native: no native module in Jest; stub to a no-op.
jest.mock('@notifee/react-native', () => ({
  __esModule: true,
  default: {
    createChannel: jest.fn(() => Promise.resolve()),
    displayNotification: jest.fn(() => Promise.resolve('')),
    requestPermission: jest.fn(() => Promise.resolve({authorizationStatus: 1})),
  },
}));

// react-native-camera-kit: stub out the native camera component (no native module in Jest).
jest.mock('react-native-camera-kit', () => {
  const React = require('react');
  const {View} = require('react-native');
  return {
    __esModule: true,
    Camera: props => React.createElement(View, props, props && props.children),
    CameraType: {Back: 'back', Front: 'front'},
  };
});

// react-native-svg: render every primitive as a plain View so layout-free tests pass.
jest.mock('react-native-svg', () => {
  const React = require('react');
  const {View} = require('react-native');
  const make = name => props => React.createElement(View, props, props && props.children);
  const Svg = make('Svg');
  return new Proxy(
    {__esModule: true, default: Svg},
    {get: (target, key) => (key in target ? target[key] : make(String(key)))},
  );
});
