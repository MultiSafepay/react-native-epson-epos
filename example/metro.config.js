/* eslint-disable no-undef */
// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const config = getDefaultConfig(__dirname);

const libraryRoot = path.resolve(__dirname, "..");
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The library source lives in ../src and is bundled from there. Its own
// node_modules hold the library's dev tooling (another Expo SDK, React and
// expo-modules-core), which must never reach the app: a second copy of
// expo-modules-core or React breaks the app at launch. Block the whole folder
// so the library's imports (react, react-native, expo-modules-core) resolve
// from this app's node_modules.
config.resolver.blockList = [
  ...Array.from(config.resolver.blockList ?? []),
  new RegExp(`^${escape(path.join(libraryRoot, "node_modules"))}[\\\\/]`),
];

config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")];

config.watchFolders = [libraryRoot];

config.transformer.getTransformOptions = async () => ({
  transform: {
    experimentalImportSupport: false,
    inlineRequires: true,
  },
});

module.exports = config;
