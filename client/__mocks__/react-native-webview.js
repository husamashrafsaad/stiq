// Deterministic Jest stub for react-native-webview.
//
// The real package ships ESM that Jest doesn't transform, so any suite that
// transitively loads SafeWebView would otherwise crash with "Cannot use import
// statement outside a module" whenever a setupFiles `jest.mock` lost the race
// (flaky under parallel workers, reliably broken under --runInBand). Wiring this
// stub through `moduleNameMapper` in jest.config.js resolves the module before any
// load/transform happens, so it is bulletproof in every run mode.
const React = require('react');
const {View} = require('react-native');

function WebView(props) {
  return React.createElement(View, props, props && props.children);
}

module.exports = {__esModule: true, WebView, default: WebView};
