/**
 * Expo config plugin: native init before the JS bundle, and a note to compose Hermes maps on EAS.
 *
 * ```json
 * { "plugins": [["@trel-to/react-native", { "apiKey": "trel_sk_…" }]] }
 * ```
 *
 * `@expo/config-plugins` is required only when this plugin runs (Expo projects).
 */
function withTrel(config, props = {}) {
  let plugins;
  try {
    plugins = require("@expo/config-plugins");
  } catch {
    throw new Error("@trel-to/react-native: install expo to use the config plugin");
  }
  const fs = require("fs");
  const path = require("path");
  const { withAndroidManifest, withAppDelegate, withDangerousMod, AndroidConfig } = plugins;
  const apiKey = String(props.apiKey || "");
  const environment = String(props.environment || "production");
  const release = props.release ? String(props.release) : "";

  config = withAndroidManifest(config, (cfg) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, "to.trel.API_KEY", apiKey);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, "to.trel.ENVIRONMENT", environment);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, "to.trel.PLATFORM", "react-native");
    if (release) AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, "to.trel.RELEASE", release);
    return cfg;
  });

  config = withAppDelegate(config, (cfg) => {
    const swift = cfg.modResults.language === "swift";
    let contents = cfg.modResults.contents;
    if (swift) {
      if (!contents.includes("import Trel")) contents = `import Trel\n${contents}`;
      if (!contents.includes("TrelBootstrap.start")) {
        contents = contents.replace(
          /didFinishLaunchingWithOptions[^{]*\{/,
          (match) =>
            `${match}\n    TrelBootstrap.start(apiKey: ${JSON.stringify(apiKey)}, environment: ${JSON.stringify(environment)}, release: ${release ? JSON.stringify(release) : "nil"})\n`,
        );
      }
    } else if (!contents.includes("TrelBootstrap startWithApiKey")) {
      if (!contents.includes("#import <Trel/Trel-Swift.h>") && !contents.includes("Trel-Swift.h")) {
        contents = `#import <Trel/Trel-Swift.h>\n${contents}`;
      }
      contents = contents.replace(
        /didFinishLaunchingWithOptions[^{]*\{/,
        (match) =>
          `${match}\n  [TrelBootstrap startWithApiKey:${objcString(apiKey)} environment:${objcString(environment)} release:${release ? objcString(release) : "nil"}];\n`,
      );
    }
    cfg.modResults.contents = contents;
    return cfg;
  });

  config = withDangerousMod(config, [
    "android",
    (cfg) => {
      const pkgPath = path.join(cfg.modRequest.projectRoot, "package.json");
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        pkg.scripts = pkg.scripts || {};
        if (!pkg.scripts["eas-build-on-success"]) {
          pkg.scripts["eas-build-on-success"] = "node ./node_modules/@trel-to/react-native/eas-build.js";
        }
        fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
      } catch {
        /* app package.json is optional during config evaluation */
      }
      return cfg;
    },
  ]);

  return config;
}

function objcString(value) {
  return `@"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

module.exports = withTrel;
