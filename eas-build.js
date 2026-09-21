/**
 * EAS `eas-build-on-success` hook. Composes Hermes maps found under the build
 * and uploads them when TREL_KEY and TREL_RELEASE are set.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

function walk(dir, out) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
}

const root = process.cwd();
const files = [];
walk(root, files);
const composed = [];
const hermesMaps = files.filter((file) => file.endsWith(".hbc.map"));
const script = path.join(root, "node_modules/react-native/scripts/compose-source-maps.js");
for (const hermesMap of hermesMaps) {
  const jsMap = hermesMap.replace(/\.hbc\.map$/, ".map");
  if (!fs.existsSync(jsMap) || !fs.existsSync(script)) continue;
  const out = hermesMap.replace(/\.hbc\.map$/, ".composed.map");
  execFileSync(process.execPath, [script, jsMap, hermesMap, "-o", out], { stdio: "inherit" });
  composed.push(out);
  console.log(`trel: composed ${out}`);
}

const key = process.env.TREL_KEY;
const release = process.env.TREL_RELEASE;
if (!key || !release) {
  console.log("trel: set TREL_KEY and TREL_RELEASE to upload maps from EAS");
  process.exit(0);
}

async function upload() {
  const maps = composed.length > 0 ? composed : files.filter((file) => file.endsWith(".bundle.map") || file.endsWith(".jsbundle.map"));
  for (const map of maps) {
    const bytes = fs.readFileSync(map);
    let debugId = "";
    try {
      debugId = JSON.parse(bytes.toString("utf8")).debugId || "";
    } catch {
      debugId = "";
    }
    const fileName = path.basename(map);
    const url = new URL(process.env.TREL_API_URL || "https://api.trel.to");
    url.pathname = "/sourcemaps";
    url.searchParams.set("release", release);
    url.searchParams.set("file", fileName);
    if (debugId) url.searchParams.set("debugId", debugId);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "x-trel-key": key, "content-type": "application/json" },
        body: bytes,
      });
      if (!res.ok) console.error(`trel: upload ${fileName} failed (${res.status})`);
      else console.log(`trel: uploaded ${fileName}`);
    } catch (err) {
      console.error(`trel: upload ${fileName} failed (${err.message})`);
    }
  }
}

upload();
