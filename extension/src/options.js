const DEFAULTS = { enabled: true, threshold: 0.65, blur: false, minSize: 96 };
const element = (id) => document.getElementById(id);
let savedTimer;

function announce(message) {
  clearTimeout(savedTimer);
  element("saved").textContent = message;
  savedTimer = setTimeout(() => {
    element("saved").textContent = "";
  }, 2200);
}

function render(settings) {
  element("enabled").checked = Boolean(settings.enabled);
  element("blur").checked = Boolean(settings.blur);
  element("threshold").value = Number(settings.threshold);
  element("threshold-value").textContent = `${Math.round(Number(settings.threshold) * 100)}%`;
  element("min-size").value = Number(settings.minSize);
}

function save(key, value) {
  chrome.storage.local.set({ [key]: value }).then(() => announce("Saved locally."));
}

chrome.storage.local.get(DEFAULTS, render);

element("enabled").addEventListener("change", (event) => save("enabled", event.target.checked));
element("blur").addEventListener("change", (event) => save("blur", event.target.checked));
element("threshold").addEventListener("input", (event) => {
  const value = Number(event.target.value);
  element("threshold-value").textContent = `${Math.round(value * 100)}%`;
  save("threshold", value);
});
element("min-size").addEventListener("change", (event) => {
  const value = Math.max(64, Math.min(512, Number(event.target.value) || DEFAULTS.minSize));
  event.target.value = value;
  save("minSize", value);
});

element("restore").addEventListener("click", async () => {
  await chrome.storage.local.set(DEFAULTS);
  render(DEFAULTS);
  announce("Recommended settings restored.");
});

element("clear-cache").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ kind: "originlens:clear-cache" });
  announce("Score cache cleared.");
});

element("setup").addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("src/setup.html") });
});

chrome.runtime.sendMessage({ kind: "originlens:model-status" }, (status) => {
  const dot = element("status-dot");
  if (status?.ready) {
    dot.classList.add("is-ready");
    element("model-status").textContent = `Detector ready · ${status.ep === "webgpu" ? "WebGPU" : "WASM"}`;
  } else {
    dot.classList.add("is-error");
    element("model-status").textContent = "Model setup required";
  }
});
