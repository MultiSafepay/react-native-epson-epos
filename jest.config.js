// Runs the unit tests once per native platform (iOS and Android), because the
// native module behaves differently on each one.
const createJestPreset = require("expo-module-scripts/createJestPreset");

module.exports = {
  projects: [
    require("jest-expo/ios/jest-preset"),
    require("jest-expo/android/jest-preset"),
  ].map((preset) => {
    const config = createJestPreset(preset);
    delete config.watchPlugins;
    const transform = { ...config.transform };
    const [tsJest, tsJestOptions] = transform["^.+\\.tsx?$"];
    // Type-check our sources only, not third-party TypeScript in node_modules.
    transform["^.+\\.tsx?$"] = [
      tsJest,
      { ...tsJestOptions, diagnostics: { exclude: ["**/node_modules/**"] } },
    ];
    return { ...config, transform, roots: ["<rootDir>/src"] };
  }),
};
