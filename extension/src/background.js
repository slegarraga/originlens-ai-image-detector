// MV3 service worker: validates requests, deduplicates inference, maintains a
// bounded LRU result cache, and keeps all GPU/WASM work in an offscreen page.

const OFFSCREEN_URL = "src/offscreen.html";
const CACHE_MAX = 1_024;
const MAX_URL_CHARS = 8_192;
const MAX_DATA_URL_CHARS = 8 * 1_048_576;
const cache = new Map();
const inflight = new Map();
const frameStats = new Map();
let offscreenReady;

function isSupportedSource(value) {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.length > MAX_DATA_URL_CHARS) return false;
  if (value.length > MAX_URL_CHARS && !value.startsWith("data:")) return false;
  try {
    const protocol = new URL(value).protocol;
    if (!["http:", "https:", "data:", "blob:"].includes(protocol)) return false;
    return value.length <= (protocol === "data:" ? MAX_DATA_URL_CHARS : MAX_URL_CHARS);
  } catch {
    return false;
  }
}

async function cacheKey(request) {
  const source = request.source || request.url;
  if (source?.startsWith("data:")) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
    const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `data:${hex}`;
  }
  if (source?.startsWith("blob:")) return source;
  return null;
}

function cacheGet(key) {
  if (!cache.has(key)) return undefined;
  const value = cache.get(key);
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function cachePut(key, value) {
  if (cache.has(key)) cache.delete(key);
  while (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, value);
}

async function ensureOffscreen() {
  if (!offscreenReady) {
    offscreenReady = (async () => {
      if (!(await chrome.offscreen.hasDocument())) {
        await chrome.offscreen.createDocument({
          url: OFFSCREEN_URL,
          reasons: ["WORKERS"],
          justification: "Runs private, local image inference with WebGPU or WebAssembly.",
        });
      }
    })().catch((error) => {
      offscreenReady = undefined;
      throw error;
    });
  }
  return offscreenReady;
}

async function analyze(request) {
  const source = request?.source || request?.url;
  const fallbackDataUrl = request?.fallbackDataUrl;
  if (!isSupportedSource(source) && !isSupportedSource(fallbackDataUrl)) {
    return { ok: false, error: "Unsupported image source." };
  }

  const key = await cacheKey({ source: source || fallbackDataUrl });
  const inflightKey = key || `url:${source}`;
  const cached = key ? cacheGet(key) : undefined;
  if (cached) return cached;
  if (inflight.has(inflightKey)) return inflight.get(inflightKey);

  const job = (async () => {
    await ensureOffscreen();
    const response = await chrome.runtime.sendMessage({
      kind: "originlens:infer",
      source,
      fallbackDataUrl,
    });
    const result = response?.ok
      ? {
          ok: true,
          score: response.score,
          modelScore: response.modelScore,
          ms: response.ms,
          ep: response.ep,
          reason: response.reason,
          evidence: response.evidence || [],
          dimensions: response.dimensions,
        }
      : { ok: false, error: response?.error || "The local detector did not respond." };
    if (result.ok && key) cachePut(key, result);
    return result;
  })().catch((error) => ({
    ok: false,
    error: error?.message || "Local analysis failed.",
  })).finally(() => inflight.delete(inflightKey));

  inflight.set(inflightKey, job);
  return job;
}

function publishTabStats(tabId) {
  const frames = frameStats.get(tabId);
  const totals = { analyzed: 0, flagged: 0, errors: 0 };
  for (const stats of frames?.values() || []) {
    totals.analyzed += Number(stats.analyzed) || 0;
    totals.flagged += Number(stats.flagged) || 0;
    totals.errors += Number(stats.errors) || 0;
  }
  chrome.action.setBadgeText({ tabId, text: totals.flagged ? String(totals.flagged) : "" });
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#B43B2E" });
  chrome.action.setTitle({
    tabId,
    title: totals.analyzed
      ? `OriginLens · ${totals.analyzed} scored · ${totals.flagged} above threshold`
      : "OriginLens AI image evidence",
  });
}

function tabStats(tabId) {
  const totals = { analyzed: 0, flagged: 0, errors: 0, pending: 0 };
  for (const stats of frameStats.get(tabId)?.values() || []) {
    for (const key of Object.keys(totals)) totals[key] += Number(stats[key]) || 0;
  }
  return totals;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.kind === "originlens:analyze") {
    analyze(message).then(sendResponse);
    return true;
  }

  if (message?.kind === "originlens:model-status") {
    (async () => {
      try {
        await ensureOffscreen();
        sendResponse(await chrome.runtime.sendMessage({ kind: "originlens:status" }));
      } catch (error) {
        sendResponse({ ok: true, ready: false, error: error?.message || "Model unavailable." });
      }
    })();
    return true;
  }

  if (message?.kind === "originlens:model-updated") {
    (async () => {
      await ensureOffscreen();
      const response = await chrome.runtime.sendMessage({ kind: "originlens:reload-model" });
      cache.clear();
      sendResponse(response?.ok ? { ok: true } : response);
    })();
    return true;
  }

  if (message?.kind === "originlens:page-update" && sender.tab?.id != null) {
    const tabId = sender.tab.id;
    if (!frameStats.has(tabId)) frameStats.set(tabId, new Map());
    frameStats.get(tabId).set(sender.frameId ?? 0, message.stats || {});
    publishTabStats(tabId);
    sendResponse({ ok: true });
    return false;
  }

  if (message?.kind === "originlens:tab-stats") {
    sendResponse(tabStats(Number(message.tabId)));
    return false;
  }

  if (message?.kind === "originlens:clear-cache") {
    cache.clear();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => frameStats.delete(tabId));

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("src/setup.html") });
  }
});
