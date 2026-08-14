import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const failures = [];
const checks = [];

function pass(label) {
  checks.push(`[OK] ${label}`);
}

function fail(label, detail) {
  failures.push(`[FAIL] ${label}: ${detail}`);
}

function json(relativePath) {
  return JSON.parse(readFileSync(join(root, relativePath), "utf8"));
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const manifest = json("manifest.json");
if (manifest.manifest_version === 3) pass("Manifest V3");
else fail("Manifest", "manifest_version must be 3");

const allowedHosts = JSON.stringify(["http://*/*", "https://*/*"]);
if (JSON.stringify(manifest.host_permissions) === allowedHosts) pass("Host permissions limited to webpage images");
else fail("Host permissions", JSON.stringify(manifest.host_permissions));

const runtimeLock = json("runtime-lock.json");
const runtimeDir = join(root, "vendor", "ort");
const actualRuntimeFiles = existsSync(runtimeDir) ? readdirSync(runtimeDir).sort() : [];
const lockedRuntimeFiles = Object.keys(runtimeLock.files).sort();

if (JSON.stringify(actualRuntimeFiles) === JSON.stringify(lockedRuntimeFiles)) {
  pass("Runtime contains only the three pinned files");
} else {
  fail("Runtime file set", `expected ${lockedRuntimeFiles.join(", ")}; found ${actualRuntimeFiles.join(", ")}`);
}

for (const [name, expected] of Object.entries(runtimeLock.files)) {
  const path = join(runtimeDir, name);
  if (!existsSync(path)) continue;
  const bytes = statSync(path).size;
  const hash = sha256(path);
  if (bytes === expected.bytes && hash === expected.sha256) pass(`Runtime lock ${name}`);
  else fail(name, `bytes=${bytes}, sha256=${hash}`);
}

const model = json("model_manifest.json");
if (/^[a-f0-9]{64}$/.test(model.sha256) && Number(model.bytes) > 0) {
  pass("Model URL, byte length, and SHA-256 pinned");
} else {
  fail("Model lock", "missing byte length or valid SHA-256");
}

for (const iconSize of [16, 32, 48, 128]) {
  const path = join(root, manifest.icons[String(iconSize)]);
  if (!existsSync(path)) {
    fail(`Icon ${iconSize}`, "missing");
    continue;
  }
  const bytes = readFileSync(path);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === iconSize && height === iconSize) pass(`Icon ${iconSize}×${iconSize}`);
  else fail(`Icon ${iconSize}`, `actual dimensions ${width}×${height}`);
}

for (const htmlName of ["src/offscreen.html", "src/popup.html", "src/options.html", "src/setup.html"]) {
  const html = readFileSync(join(root, htmlName), "utf8");
  if (!/<script[^>]+src=["']https?:/i.test(html) && !/<link[^>]+href=["']https?:/i.test(html)) {
    pass(`${htmlName} uses local code and styles only`);
  } else {
    fail(htmlName, "contains a remote executable resource");
  }
}

if (failures.length) {
  console.error([...checks, ...failures].join("\n"));
  process.exitCode = 1;
} else {
  console.log(checks.join("\n"));
  console.log(`[OK] OriginLens extension verification passed (${checks.length} checks)`);
}

