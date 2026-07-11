module.exports = {
  project: {
    android: {
      packageName: 'com.stiq.client',
    },
  },
  // Bundled display faces for the Newsstand covers (design_handoff_newsstand method step 6:
  // "the covers are unrecognizable in the wrong faces"). These OFL fonts are linked as RN assets
  // AND copied into android/app/src/main/assets/fonts so the Metro-less debug build embeds them.
  // Referenced by family name in newsstand/ui/tokens.ts (Space Mono, Archivo Black/Narrow, Libre
  // Baskerville). Run `npx react-native-asset` after adding faces to re-sync the android copy.
  assets: ['./assets/fonts'],
};
