module.exports = {
  preset: 'react-native',
  setupFiles: ['<rootDir>/jest.setup.js'],
  // react-native-webview ships untransformed ESM; resolve it to a deterministic stub
  // before any load/transform so suites that transitively pull in SafeWebView never hit
  // "Cannot use import statement outside a module" (was flaky under parallel workers and
  // reliably broken under --runInBand when the old setupFiles jest.mock lost the race).
  moduleNameMapper: {
    '^react-native-webview$': '<rootDir>/__mocks__/react-native-webview.js',
  },
  // nostr-tools and its @noble/@scure crypto deps ship ESM that Jest must transform.
  transformIgnorePatterns: [
    'node_modules/(?!(?:jest-)?(@react-native|react-native|react-native-camera-kit|@react-native-community|react-native-image-picker|nostr-tools|@noble|@scure|@cloudflare)/)',
  ],
};
