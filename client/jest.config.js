module.exports = {
  preset: 'react-native',
  setupFiles: ['<rootDir>/jest.setup.js'],
  // nostr-tools and its @noble/@scure crypto deps ship ESM that Jest must transform.
  transformIgnorePatterns: [
    'node_modules/(?!(?:jest-)?(@react-native|react-native|react-native-camera-kit|@react-native-community|react-native-image-picker|nostr-tools|@noble|@scure|@cloudflare)/)',
  ],
};
