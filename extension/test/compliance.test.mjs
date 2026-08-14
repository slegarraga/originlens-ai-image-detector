import { readFile } from "node:fs/promises";
import { test } from "node:test";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const json = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));

test("ships a narrowly scoped Manifest V3 extension", async () => {
  const manifest = await json("manifest.json");
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, ["http://*/*", "https://*/*"]);
  assert.equal(manifest.content_scripts[0].all_frames, true);
  assert.match(manifest.content_security_policy.extension_pages, /^script-src 'self'/);
  assert.doesNotMatch(manifest.content_security_policy.extension_pages, /https?:/);
});

test("pins one MIT model by URL, length, and SHA-256", async () => {
  const model = await json("model_manifest.json");
  assert.match(model.model_url, /^https:\/\/github\.com\//);
  assert.match(model.sha256, /^[a-f0-9]{64}$/);
  assert.equal(model.bytes, 43_779_538);
  assert.equal(model.license, "MIT");
  assert.equal(model.calibration.display_threshold, 0.65);
});

test("runtime source contains no telemetry or remote inference transports", async () => {
  const files = [
    "src/background.js",
    "src/content.js",
    "src/offscreen.js",
    "src/forensics.js",
    "src/image-headers.js",
  ];
  const source = (await Promise.all(files.map((path) => readFile(new URL(path, root), "utf8")))).join("\n");
  assert.doesNotMatch(source, /WebSocket|EventSource|sendBeacon|XMLHttpRequest/);
  const withoutEvidenceUri = source.replaceAll(
    "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
    "",
  );
  assert.doesNotMatch(withoutEvidenceUri, /https?:\/\//);
});

test("model setup verifies, stages, re-verifies, then atomically promotes a pointer", async () => {
  const setup = await readFile(new URL("src/setup.js", root), "utf8");
  const verifyIndex = setup.indexOf("await verifyArtifact(buffer, manifest)");
  const writeIndex = setup.indexOf("await opfsWrite(modelFile, buffer)");
  const readbackIndex = setup.indexOf("await verifyArtifact(await staged.arrayBuffer(), manifest)");
  const promoteIndex = setup.indexOf("await opfsWrite(ACTIVE_MODEL_FILE, pointer)");
  assert.ok(verifyIndex >= 0 && writeIndex > verifyIndex);
  assert.ok(readbackIndex > writeIndex && promoteIndex > readbackIndex);
  assert.match(setup, /crypto\.subtle\.digest\("SHA-256"/);
});

test("runtime rechecks the model digest and never lets metadata bypass inference", async () => {
  const runtime = await readFile(new URL("src/offscreen.js", root), "utf8");
  assert.match(runtime, /await sha256hex\(bytes\)/);
  assert.match(runtime, /const outputs = await session\.run/);
  assert.doesNotMatch(runtime, /if \(metadata\.hit\)/);
  assert.match(runtime, /evidence: metadata\.evidence/);
});

test("image work is bounded and serialized from fetch through inference", async () => {
  const runtime = await readFile(new URL("src/offscreen.js", root), "utf8");
  assert.match(runtime, /MAX_IMAGE_BYTES = 32 \* 1_048_576/);
  assert.match(runtime, /MAX_IMAGE_PIXELS = 36_000_000/);
  assert.match(runtime, /MAX_IMAGE_DIMENSION = 16_384/);
  assert.match(runtime, /FETCH_TIMEOUT_MS = 20_000/);
  assert.match(runtime, /blob\.slice\(0, FORENSICS_LIMIT_BYTES\)/);
  assert.match(runtime, /inferenceQueue\.then/);
  const headerCheck = runtime.indexOf("sniffImageDimensions(dimensionBytes)");
  const bitmapDecode = runtime.indexOf("createImageBitmap(blob)");
  assert.ok(headerCheck >= 0 && bitmapDecode > headerCheck);

  const headers = await readFile(new URL("src/image-headers.js", root), "utf8");
  assert.match(headers, /MAX_BMFF_BOXES = 4_096/);

  const content = await readFile(new URL("src/content.js", root), "utf8");
  const rescan = content.slice(content.indexOf("function rescan()"), content.indexOf("function start()"));
  assert.doesNotMatch(rescan, /requestAnalysis/);
});

test("preferences stay in local extension storage", async () => {
  const files = ["src/content.js", "src/popup.js", "src/options.js"];
  const source = (await Promise.all(files.map((path) => readFile(new URL(path, root), "utf8")))).join("\n");
  assert.doesNotMatch(source, /storage\.sync/);
  assert.match(source, /storage\.local/);
});
