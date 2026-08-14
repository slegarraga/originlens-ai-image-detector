const DEFAULTS = { enabled: true, threshold: 0.65, blur: false };
const SOURCE_URL = "https://github.com/slegarraga/originlens-ai-image-detector";
const element = (id) => document.getElementById(id);

function renderThreshold(value) {
  const percent = `${Math.round(Number(value) * 100)}%`;
  element("threshold-value").textContent = percent;
  element("threshold").value = value;
}

function saveSetting(key, value) {
  return chrome.storage.local.set({ [key]: value });
}

chrome.storage.local.get(DEFAULTS, (settings) => {
  element("enabled").checked = settings.enabled;
  element("blur").checked = settings.blur;
  renderThreshold(settings.threshold);
});

element("enabled").addEventListener("change", (event) => saveSetting("enabled", event.target.checked));
element("blur").addEventListener("change", (event) => saveSetting("blur", event.target.checked));
element("threshold").addEventListener("input", (event) => {
  const value = Number(event.target.value);
  renderThreshold(value);
  saveSetting("threshold", value);
});
element("reset-threshold").addEventListener("click", () => {
  renderThreshold(DEFAULTS.threshold);
  saveSetting("threshold", DEFAULTS.threshold);
});

element("setup").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("src/setup.html") });
});
element("options").addEventListener("click", (event) => {
  event.preventDefault();
  chrome.runtime.openOptionsPage();
});
element("source").addEventListener("click", (event) => {
  event.preventDefault();
  chrome.tabs.create({ url: SOURCE_URL });
});

chrome.runtime.sendMessage({ kind: "originlens:model-status" }, (status) => {
  const dot = element("status-dot");
  if (status?.ready) {
    dot.classList.add("is-ready");
    element("model-status").textContent = `Ready · ${status.ep === "webgpu" ? "WebGPU" : "WASM"}`;
  } else {
    dot.classList.add("is-error");
    element("model-status").textContent = "Model setup needed";
  }
});

chrome.tabs.query({ active: true, currentWindow: true }, async ([tab]) => {
  if (!tab?.id) return;
  const stats = await chrome.runtime.sendMessage({ kind: "originlens:tab-stats", tabId: tab.id }).catch(() => null);
  if (stats) {
    element("analyzed").textContent = stats.analyzed;
    element("flagged").textContent = stats.flagged;
  }

  element("rescan").addEventListener("click", async () => {
    element("rescan").disabled = true;
    try {
      await chrome.tabs.sendMessage(tab.id, { kind: "originlens:rescan" });
      element("rescan").textContent = "Rescanning…";
      setTimeout(() => window.close(), 500);
    } catch {
      element("rescan").textContent = "Page unavailable";
    }
  });
});
