// Android Gradle Plugin 9 (Expo SDK 58+) no longer generates BuildConfig for
// library modules by default. react-native-epson-epos <= 0.14 reads
// BuildConfig.DEBUG in EpsonManager.kt, so re-enable it for that module only.
// Safe on older SDKs (AGP 8), where it is a no-op. See docs/NATIVE_ISSUES.md.
const { withProjectBuildGradle } = require("expo/config-plugins");

const MARKER = "// @epson-android-buildconfig";
const SNIPPET = `
${MARKER}
subprojects { sub ->
  if (sub.name == "react-native-epson-epos") {
    sub.pluginManager.withPlugin("com.android.library") {
      sub.android.buildFeatures.buildConfig = true
    }
  }
}
`;

module.exports = function withEpsonAndroidBuildConfig(config) {
  return withProjectBuildGradle(config, (mod) => {
    if (mod.modResults.language !== "groovy") {
      throw new Error("withEpsonAndroidBuildConfig: expected a Groovy build.gradle");
    }
    if (!mod.modResults.contents.includes(MARKER)) {
      mod.modResults.contents += SNIPPET;
    }
    return mod;
  });
};
