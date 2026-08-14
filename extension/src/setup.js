const elements = {
  status: document.getElementById("status"),
  progress: document.getElementById("progress"),
  download: document.getElementById("download"),
  localFile: document.getElementById("localfile"),
  console: document.getElementById("setup-console"),
};

let manifestPromise;
const ACTIVE_MODEL_FILE = "active_model.json";

function loadManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch(chrome.runtime.getURL("model_manifest.json")).then((response) => {
      if (!response.ok) throw new Error("The bundled model manifest is missing.");
      return response.json();
    });
  }
  return manifestPromise;
}

function setStatus(message, { progress, state = "working" } = {}) {
  elements.status.textContent = message;
  elements.console.dataset.state = state;
  elements.console.setAttribute("aria-busy", String(state === "working"));
  if (Number.isFinite(progress)) elements.progress.value = Math.max(0, Math.min(100, progress));
}

async function opfsWrite(name, data) {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(data);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
}

async function opfsRead(name) {
  const root = await navigator.storage.getDirectory();
  try {
    const handle = await root.getFileHandle(name);
    return await handle.getFile();
  } catch {
    return null;
  }
}

async function opfsRemove(name) {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(name).catch(() => {});
}

async function sha256hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyArtifact(buffer, manifest) {
  if (manifest.bytes && buffer.byteLength !== manifest.bytes) {
    throw new Error(`Unexpected model size: ${buffer.byteLength.toLocaleString()} bytes.`);
  }
  const hash = await sha256hex(buffer);
  if (!manifest.sha256 || hash !== manifest.sha256) {
    throw new Error(`Checksum mismatch (received ${hash.slice(0, 12)}…). The file was not stored.`);
  }
}

async function finishInstall(buffer, manifest) {
  setStatus("Verifying byte length and SHA-256…", { progress: 92 });
  await verifyArtifact(buffer, manifest);

  const modelFile = `model-${manifest.sha256.slice(0, 24)}.onnx`;
  const previousActiveFile = await opfsRead(ACTIVE_MODEL_FILE);
  const previousPointer = previousActiveFile ? await previousActiveFile.text() : null;
  let previousModelFile;
  try {
    previousModelFile = JSON.parse(previousPointer)?.modelFile;
  } catch {
    previousModelFile = undefined;
  }
  let promoted = false;
  let status;
  try {
    setStatus("Staging the verified model locally…", { progress: 95 });
    await opfsWrite(modelFile, buffer);
    const staged = await opfsRead(modelFile);
    if (!staged) throw new Error("The staged model could not be reopened.");
    await verifyArtifact(await staged.arrayBuffer(), manifest);

    const pointer = JSON.stringify({
      schema: 1,
      version: manifest.version,
      modelFile,
      sha256: manifest.sha256,
      bytes: manifest.bytes,
      installedAt: new Date().toISOString(),
    });
    await opfsWrite(ACTIVE_MODEL_FILE, pointer);
    promoted = true;

    setStatus("Starting a clean local inference session…", { progress: 98 });
    const updated = await chrome.runtime.sendMessage({ kind: "originlens:model-updated" });
    if (!updated?.ok) throw new Error(updated?.error || "The local runtime could not load the model.");

    status = await chrome.runtime.sendMessage({ kind: "originlens:model-status" });
    if (!status?.ready) throw new Error(status?.error || "The model was stored but did not initialize.");
  } catch (error) {
    if (promoted) {
      if (previousPointer != null) await opfsWrite(ACTIVE_MODEL_FILE, previousPointer);
      else await opfsRemove(ACTIVE_MODEL_FILE);
      await chrome.runtime.sendMessage({ kind: "originlens:model-updated" }).catch(() => {});
    }
    if (modelFile !== previousModelFile) await opfsRemove(modelFile);
    throw error;
  }

  if (
    previousModelFile &&
    previousModelFile !== modelFile &&
    /^model-[a-f0-9]{16,64}\.onnx$/.test(previousModelFile)
  ) {
    await opfsRemove(previousModelFile);
  }
  await opfsRemove("model.onnx");

  setStatus(
    `Ready. ${status.ep === "webgpu" ? "Hardware WebGPU" : "WebAssembly"} inference is active and the model can run offline.`,
    { progress: 100, state: "ready" },
  );
  elements.download.textContent = "Reinstall verified model";
}

async function downloadModel() {
  elements.download.disabled = true;
  try {
    const manifest = await loadManifest();
    if (!manifest.model_url) throw new Error("This build does not pin a model URL.");

    setStatus("Downloading the pinned model…", { progress: 2 });
    const response = await fetch(manifest.model_url, { cache: "no-store", credentials: "omit" });
    if (!response.ok || !response.body) throw new Error(`Model download failed with HTTP ${response.status}.`);

    const expected = Number(manifest.bytes) || Number(response.headers.get("content-length")) || 0;
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (expected && received > expected) {
        await reader.cancel();
        throw new Error("The downloaded file is larger than the pinned artifact.");
      }
      chunks.push(value);
      const percent = expected ? Math.min(90, Math.round((received / expected) * 90)) : 20;
      setStatus(`Downloading… ${(received / 1_048_576).toFixed(1)} MB`, { progress: percent });
    }

    const buffer = await new Blob(chunks).arrayBuffer();
    await finishInstall(buffer, manifest);
  } catch (error) {
    setStatus(error?.message || "Model setup failed.", { state: "error" });
  } finally {
    elements.download.disabled = false;
  }
}

async function loadLocalFile(file) {
  elements.localFile.disabled = true;
  try {
    const manifest = await loadManifest();
    setStatus(`Checking ${file.name}…`, { progress: 20 });
    await finishInstall(await file.arrayBuffer(), manifest);
  } catch (error) {
    setStatus(error?.message || "The selected model was rejected.", { state: "error" });
  } finally {
    elements.localFile.disabled = false;
    elements.localFile.value = "";
  }
}

elements.download.addEventListener("click", downloadModel);
elements.localFile.addEventListener("change", (event) => {
  const [file] = event.target.files || [];
  if (file) loadLocalFile(file);
});

(async () => {
  try {
    const status = await chrome.runtime.sendMessage({ kind: "originlens:model-status" });
    if (status?.ready) {
      setStatus(
        `Ready. ${status.ep === "webgpu" ? "Hardware WebGPU" : "WebAssembly"} inference is active.`,
        { progress: 100, state: "ready" },
      );
      elements.download.textContent = "Reinstall verified model";
    } else {
      setStatus("No verified model is installed yet.", { progress: 0, state: "idle" });
    }
  } catch {
    setStatus("No verified model is installed yet.", { progress: 0, state: "idle" });
  }
})();
