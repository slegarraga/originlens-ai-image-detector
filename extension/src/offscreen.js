// Offscreen inference runtime. Image bytes are fetched from their original page
// source and processed locally; no image, score, or telemetry is sent elsewhere.

import { FORENSICS_LIMIT_BYTES, sniffMetadata } from "./forensics.js";
import { isIsoBmffImage, sniffImageDimensions } from "./image-headers.js";

const MODEL_FILE = "model.onnx";
const ACTIVE_MODEL_FILE = "active_model.json";
const MAX_IMAGE_BYTES = 32 * 1_048_576;
const MAX_IMAGE_PIXELS = 36_000_000;
const MAX_IMAGE_DIMENSION = 16_384;
const FETCH_TIMEOUT_MS = 20_000;

let sessionPromise;
let modelMeta;
let executionProvider = "none";

async function opfsRead(name) {
  const root = await navigator.storage.getDirectory();
  try {
    const fileHandle = await root.getFileHandle(name);
    return await fileHandle.getFile();
  } catch {
    return null;
  }
}

async function loadBundledMeta() {
  const response = await fetch(chrome.runtime.getURL("model_manifest.json"));
  if (!response.ok) throw new Error("Model manifest is unavailable.");
  return response.json();
}

async function sha256hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function resolveModelFile(meta) {
  const active = await opfsRead(ACTIVE_MODEL_FILE);
  if (active) {
    let pointer;
    try {
      pointer = JSON.parse(await active.text());
    } catch {
      throw new Error("model-pointer-invalid");
    }
    if (
      pointer?.sha256 !== meta.sha256 ||
      Number(pointer?.bytes) !== Number(meta.bytes) ||
      !/^model-[a-f0-9]{16,64}\.onnx$/.test(pointer?.modelFile || "")
    ) {
      throw new Error("model-pointer-mismatch");
    }
    const selected = await opfsRead(pointer.modelFile);
    if (!selected) throw new Error("model-not-installed");
    return selected;
  }

  // One-release compatibility path for pre-pointer local installs.
  const legacy = await opfsRead(MODEL_FILE);
  if (!legacy) throw new Error("model-not-installed");
  return legacy;
}

async function hasHardwareWebGpu() {
  try {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    return Boolean(adapter && !adapter.isFallbackAdapter);
  } catch {
    return false;
  }
}

async function createSession() {
  modelMeta = await loadBundledMeta();
  const modelFile = await resolveModelFile(modelMeta);
  if (modelMeta.bytes && modelFile.size !== modelMeta.bytes) {
    throw new Error("model-size-mismatch");
  }

  ort.env.wasm.wasmPaths = chrome.runtime.getURL("vendor/ort/");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = "warning";

  const bytes = await modelFile.arrayBuffer();
  if (!modelMeta.sha256 || await sha256hex(bytes) !== modelMeta.sha256) {
    throw new Error("model-checksum-mismatch");
  }
  if (await hasHardwareWebGpu()) {
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ["webgpu"],
        graphOptimizationLevel: "all",
      });
      executionProvider = "webgpu";
      return session;
    } catch (error) {
      console.warn("OriginLens WebGPU initialization failed; using WASM.", error);
    }
  }

  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
  executionProvider = "wasm";
  return session;
}

function getSession() {
  if (!sessionPromise) {
    sessionPromise = createSession().catch((error) => {
      sessionPromise = undefined;
      executionProvider = "none";
      throw error;
    });
  }
  return sessionPromise;
}

async function fetchImage(source, fallbackDataUrl) {
  let lastError;
  for (const candidate of [source, fallbackDataUrl]) {
    if (!candidate) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort("image-fetch-timeout"), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(candidate, {
        credentials: "omit",
        cache: "force-cache",
        signal: controller.signal,
      });
      if (!response.ok) {
        lastError = new Error(`Image request failed with HTTP ${response.status}.`);
        continue;
      }
      const declaredBytes = Number(response.headers.get("content-length")) || 0;
      if (declaredBytes > MAX_IMAGE_BYTES) throw new Error("image-too-large");
      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (contentType && !contentType.startsWith("image/") && !contentType.includes("octet-stream")) {
        throw new Error("image-type-unsupported");
      }
      const blob = await response.blob();
      if (blob.size > MAX_IMAGE_BYTES) throw new Error("image-too-large");
      return blob;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error("image-unreadable");
}

// Torchvision evaluation protocol: resize the shorter side to S, center-crop C,
// convert RGB to [0,1], then apply ImageNet normalization in NCHW order.
function preprocess(bitmap, meta) {
  const resize = Number(meta.resize_shorter_side);
  const crop = Number(meta.input_size);
  const scale = resize / Math.min(bitmap.width, bitmap.height);
  const resizedWidth = Math.max(crop, Math.round(bitmap.width * scale));
  const resizedHeight = Math.max(crop, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(resizedWidth, resizedHeight);
  const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, resizedWidth, resizedHeight);

  const left = Math.floor((resizedWidth - crop) / 2);
  const top = Math.floor((resizedHeight - crop) / 2);
  const rgba = context.getImageData(left, top, crop, crop).data;
  const pixels = crop * crop;
  const tensor = new Float32Array(3 * pixels);
  const [meanR, meanG, meanB] = meta.norm_mean;
  const [stdR, stdG, stdB] = meta.norm_std;

  for (let index = 0; index < pixels; index++) {
    const rgbaIndex = index * 4;
    tensor[index] = (rgba[rgbaIndex] / 255 - meanR) / stdR;
    tensor[pixels + index] = (rgba[rgbaIndex + 1] / 255 - meanG) / stdG;
    tensor[2 * pixels + index] = (rgba[rgbaIndex + 2] / 255 - meanB) / stdB;
  }

  return new ort.Tensor("float32", tensor, [1, 3, crop, crop]);
}

function calibrate(logit, meta) {
  const calibration = meta.calibration || {};
  const temperature = Number(calibration.temperature) || 1;
  const bias = Number(calibration.bias) || 0;
  const value = Number(logit) / temperature + bias;
  return Math.min(0.999999, Math.max(0.000001, 1 / (1 + Math.exp(-value))));
}

function assertSafeDimensions({ width, height }) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error("image-format-unrecognized");
  }
  if (width < 32 || height < 32) throw new Error("image-too-small");
  if (
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    throw new Error("image-dimensions-unsafe");
  }
}

async function inferSerial({ source, fallbackDataUrl }) {
  const startedAt = performance.now();
  const [session, blob] = await Promise.all([getSession(), fetchImage(source, fallbackDataUrl)]);
  const metadataHead = new Uint8Array(
    await blob.slice(0, FORENSICS_LIMIT_BYTES).arrayBuffer(),
  );
  const metadata = sniffMetadata(metadataHead);
  // ISO-BMFF dimensions live in nested boxes and may occur beyond the metadata
  // preview. The encoded file is already capped at 32 MiB, so validate its full
  // box tree before decode. Common raster formats use only their bounded header.
  const dimensionBytes = isIsoBmffImage(metadataHead)
    ? new Uint8Array(await blob.arrayBuffer())
    : metadataHead;
  const encodedDimensions = sniffImageDimensions(dimensionBytes);
  if (!encodedDimensions) throw new Error("image-format-unrecognized");
  assertSafeDimensions(encodedDimensions);

  const bitmap = await createImageBitmap(blob);
  try {
    assertSafeDimensions(bitmap);
    const input = preprocess(bitmap, modelMeta);
    const outputs = await session.run({ [session.inputNames[0]]: input });
    const logit = Number(outputs[session.outputNames[0]].data[0]);
    const score = calibrate(logit, modelMeta);

    return {
      ok: true,
      score,
      modelScore: score,
      ms: Math.round(performance.now() - startedAt),
      ep: executionProvider,
      reason: metadata.reason,
      evidence: metadata.evidence,
      dimensions: { width: bitmap.width, height: bitmap.height },
    };
  } finally {
    bitmap.close();
  }
}

let inferenceQueue = Promise.resolve();

function infer(request) {
  const pending = inferenceQueue.then(
    () => inferSerial(request),
    () => inferSerial(request),
  );
  inferenceQueue = pending.then(() => undefined, () => undefined);
  return pending;
}

function humanizeError(error) {
  const message = String(error?.message || error || "");
  if (message.includes("model-not-installed")) return "The detector model is not installed yet.";
  if (
    message.includes("model-size-mismatch") ||
    message.includes("model-checksum-mismatch") ||
    message.includes("model-pointer")
  ) {
    return "The stored model failed integrity checks. Reinstall it from Setup.";
  }
  if (message.includes("image-too-small")) return "The image is too small for a reliable score.";
  if (message.includes("image-too-large") || message.includes("image-dimensions-unsafe")) {
    return "The image exceeds the detector's safe local processing limits.";
  }
  if (message.includes("image-type-unsupported") || message.includes("image-format-unrecognized")) {
    return "This image format is not supported.";
  }
  if (message.includes("fetch") || message.includes("request") || message.includes("unreadable")) {
    return "The image could not be read from this page.";
  }
  return "Local inference could not analyze this image.";
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.kind === "originlens:infer") {
    infer(message)
      .then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: humanizeError(error) }));
    return true;
  }

  if (message?.kind === "originlens:status") {
    (async () => {
      try {
        await getSession();
        sendResponse({
          ok: true,
          ready: true,
          ep: executionProvider,
          version: modelMeta?.version,
          model: modelMeta?.display_name || "OriginLens FT1",
        });
      } catch (error) {
        sendResponse({ ok: true, ready: false, error: humanizeError(error) });
      }
    })();
    return true;
  }

  if (message?.kind === "originlens:reload-model") {
    (async () => {
      const previous = sessionPromise;
      sessionPromise = undefined;
      modelMeta = undefined;
      executionProvider = "none";
      const oldSession = await previous?.catch(() => null);
      await oldSession?.release?.();
      await getSession();
      sendResponse({ ok: true, ep: executionProvider });
    })().catch((error) => sendResponse({ ok: false, error: humanizeError(error) }));
    return true;
  }

  return false;
});
