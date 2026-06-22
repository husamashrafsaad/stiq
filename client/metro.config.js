const {getDefaultConfig, mergeConfig} = require('@react-native/metro-config');
const fs = require('fs');
const path = require('path');

// When this client lives in a git worktree, node_modules is a junction to the main
// checkout. Metro rejects files resolved outside its project root, so add the junction's
// REAL target as a watch folder + module path. No-op for a normal (non-junction) checkout.
const localNodeModules = path.resolve(__dirname, 'node_modules');
const realNodeModules = fs.realpathSync(localNodeModules);
const isJunctioned = realNodeModules !== localNodeModules;

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 */
const config = {
  resolver: {
    unstable_enablePackageExports: true,
    ...(isJunctioned ? {nodeModulesPaths: [localNodeModules, realNodeModules]} : {}),
  },
  ...(isJunctioned ? {watchFolders: [realNodeModules]} : {}),
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
