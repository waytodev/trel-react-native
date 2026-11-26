const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

/**
 * Metro config wrapper. Prepends `var __TREL_DEBUG_ID__` to the bundle and writes the same id
 * onto the source map (`debugId`) plus a sidecar `<bundle>.map.trel-debug-id` when Metro
 * reports an output path.
 *
 * ```js
 * const { getDefaultConfig } = require("expo/metro-config");
 * const { withTrelDebugId } = require("@trel-to/react-native/metro");
 * module.exports = withTrelDebugId(getDefaultConfig(__dirname));
 * ```
 */
function withTrelDebugId(config) {
  const previous = config.serializer && config.serializer.customSerializer;
  return {
    ...config,
    serializer: {
      ...config.serializer,
      customSerializer: async (entryPoint, preModules, graph, options) => {
        const debugId = crypto.randomUUID();
        const output = previous
          ? await previous(entryPoint, preModules, graph, options)
          : await defaultBundle(entryPoint, preModules, graph, options);
        return stamp(output, debugId, options);
      },
    },
  };
}

async function defaultBundle(entryPoint, preModules, graph, options) {
  const baseJSBundle = require("metro/src/DeltaBundler/Serializers/baseJSBundle");
  const bundleToString = require("metro/src/lib/bundleToString");
  const bundle = await baseJSBundle(entryPoint, preModules, graph, options);
  return bundleToString(bundle);
}

function stamp(output, debugId, options) {
  const prefix = `var __TREL_DEBUG_ID__=${JSON.stringify(debugId)};\n`;
  if (typeof output === "string") return prefix + output;
  // The prefix adds one generated line, so shift the map by one empty line (`;`) or every
  // frame would symbolicate one line off.
  const shift = (m) => ({ ...m, debugId, mappings: typeof m.mappings === "string" ? `;${m.mappings}` : m.mappings });
  let map = output.map;
  if (typeof map === "string") {
    try {
      map = JSON.stringify(shift(JSON.parse(map)));
    } catch {
      /* keep the original map */
    }
  } else if (map && typeof map === "object") {
    map = shift(map);
  }
  const out = options && (options.sourceMapUrl || options.out);
  if (typeof out === "string" && out.length > 0) {
    try {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(`${out}.trel-debug-id`, debugId);
    } catch {
      /* sidecar is optional; the map's debugId is the source of truth */
    }
  }
  return { ...output, code: prefix + (output.code || ""), map };
}

module.exports = { withTrelDebugId };
