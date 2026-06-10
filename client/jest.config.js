module.exports = {
  preset: 'react-native',
  // nostr-tools and its @noble/@scure crypto deps ship ESM that Jest must transform.
  transformIgnorePatterns: [
    'node_modules/(?!(?:jest-)?(@react-native|react-native|@react-native-community|nostr-tools|@noble|@scure)/)',
  ],
};
