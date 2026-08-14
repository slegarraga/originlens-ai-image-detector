// Content script: discovers ordinary webpage images, requests local analysis,
// and renders an accessible score for every image that enters the viewport.

(() => {
  const records = new Map();
  let observedRoots = new WeakSet();
  const mutationObservers = new Set();
  const MIN_HARD_LIMIT = 64;
  const defaults = {
    enabled: true,
    threshold: 0.65,
    blur: false,
    minSize: 96,
  };

  let settings = { ...defaults };
  let running = false;
  let statsTimer;
  let layoutQueued = false;
  let activePanel;

  const intersectionObserver = new IntersectionObserver(handleIntersections, {
    rootMargin: "384px",
    threshold: 0.01,
  });

  chrome.storage.local.get(defaults, (stored) => {
    settings = { ...settings, ...stored };
    if (settings.enabled) start();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const wasEnabled = settings.enabled;
    for (const [key, value] of Object.entries(changes)) settings[key] = value.newValue;

    if (!wasEnabled && settings.enabled) start();
    if (wasEnabled && !settings.enabled) stop();

    if (settings.enabled) {
      for (const [image, record] of records) {
        if (!image.isConnected) continue;
        if (record.status === "scored") renderScore(image, record, record.result);
      }
      scheduleStats();
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.kind === "originlens:page-stats") {
      sendResponse(computeStats());
      return false;
    }
    if (message?.kind === "originlens:rescan") {
      rescan();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  function imageSource(image) {
    return image.currentSrc || image.src || "";
  }

  function eligible(image) {
    const source = imageSource(image);
    if (!source || !image.isConnected) return false;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (Math.min(width, height) < Math.max(MIN_HARD_LIMIT, Number(settings.minSize) || 96)) return false;
    const style = getComputedStyle(image);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0;
  }

  async function fallbackDataUrl(image, source) {
    try {
      const maxSide = 1_024;
      const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d", { alpha: false });
      context.drawImage(image, 0, 0, width, height);
      return canvas.toDataURL("image/png");
    } catch {
      return undefined;
    }
  }

  function ensureRecord(image) {
    let record = records.get(image);
    if (record) return record;

    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "originlens-badge is-pending";
    badge.textContent = "Scoring…";
    badge.setAttribute("aria-live", "polite");
    badge.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      togglePanel(image, record);
    });

    const panel = document.createElement("section");
    panel.className = "originlens-panel";
    panel.hidden = true;
    panel.setAttribute("aria-label", "OriginLens image analysis");

    document.documentElement.append(badge, panel);
    record = {
      badge,
      panel,
      source: "",
      status: "new",
      result: null,
      revealed: false,
    };
    records.set(image, record);
    return record;
  }

  function coveredByPageChrome(image, x, y) {
    for (const element of document.elementsFromPoint(x, y)) {
      if (element.classList?.contains("originlens-badge") || element.classList?.contains("originlens-panel")) continue;
      if (element === image || image.contains(element) || element.contains(image)) return false;
      const position = getComputedStyle(element).position;
      if (position === "fixed" || position === "sticky") return true;
    }
    return false;
  }

  function positionOverlay(image, record) {
    if (!record?.badge?.isConnected || !image.isConnected || !settings.enabled) return;
    const rect = image.getBoundingClientRect();
    const offscreen =
      rect.width === 0 ||
      rect.height === 0 ||
      rect.bottom < 0 ||
      rect.top > window.innerHeight ||
      rect.right < 0 ||
      rect.left > window.innerWidth;

    if (offscreen || coveredByPageChrome(image, rect.left + 12, rect.top + 12)) {
      record.badge.hidden = true;
      record.panel.hidden = true;
      return;
    }

    record.badge.hidden = false;
    record.badge.style.top = `${Math.max(6, rect.top + 8)}px`;
    record.badge.style.left = `${Math.max(6, rect.left + 8)}px`;

    if (!record.panel.hidden) {
      const badgeRect = record.badge.getBoundingClientRect();
      const panelWidth = Math.min(296, window.innerWidth - 24);
      const left = Math.min(window.innerWidth - panelWidth - 12, Math.max(12, badgeRect.left));
      const roomBelow = window.innerHeight - badgeRect.bottom;
      record.panel.style.width = `${panelWidth}px`;
      record.panel.style.left = `${left}px`;
      record.panel.style.top = roomBelow >= 220 ? `${badgeRect.bottom + 8}px` : "auto";
      record.panel.style.bottom = roomBelow >= 220 ? "auto" : `${window.innerHeight - badgeRect.top + 8}px`;
    }
  }

  function classification(score) {
    if (score >= settings.threshold) return "flagged";
    if (score >= Math.max(0.35, settings.threshold - 0.2)) return "uncertain";
    return "low";
  }

  function renderPending(image, record) {
    record.status = "pending";
    record.badge.className = "originlens-badge is-pending";
    record.badge.textContent = "Scoring…";
    record.badge.setAttribute("aria-label", "OriginLens is scoring this image locally");
    record.panel.hidden = true;
    positionOverlay(image, record);
    scheduleStats();
  }

  function renderScore(image, record, result) {
    record.status = "scored";
    record.result = result;
    const score = Math.min(1, Math.max(0, Number(result.score)));
    const percent = Math.round(score * 100);
    const state = classification(score);
    const flagged = state === "flagged";

    image.dataset.originlensScore = String(score);
    image.dataset.aidScore = String(score);
    image.dataset.originlensState = state;

    record.badge.className = `originlens-badge is-${state}`;
    record.badge.textContent = flagged ? `⚑ ${percent}% AI` : `${percent}% AI`;
    record.badge.setAttribute(
      "aria-label",
      flagged
        ? `OriginLens: ${percent} percent AI evidence, above the ${Math.round(settings.threshold * 100)} percent threshold`
        : `OriginLens: ${percent} percent AI evidence`,
    );

    image.classList.toggle("originlens-blurred", Boolean(settings.blur && flagged && !record.revealed));
    buildPanel(image, record, state, percent);
    positionOverlay(image, record);
    scheduleStats();
  }

  function renderError(image, record, message) {
    record.status = "error";
    record.result = { error: message };
    record.badge.className = "originlens-badge is-error";
    record.badge.textContent = "Not scored";
    record.badge.setAttribute("aria-label", `OriginLens could not score this image: ${message}`);
    image.classList.remove("originlens-blurred");
    buildErrorPanel(image, record, message);
    positionOverlay(image, record);
    scheduleStats();
  }

  function panelElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text != null) element.textContent = text;
    return element;
  }

  function buildPanel(image, record, state, percent) {
    const panel = record.panel;
    panel.replaceChildren();

    const eyebrow = panelElement("p", "originlens-panel__eyebrow", "ORIGINLENS · LOCAL ANALYSIS");
    const heading = panelElement(
      "h2",
      "originlens-panel__title",
      state === "flagged" ? "Likely AI-generated" : state === "uncertain" ? "Inconclusive signal" : "Low AI evidence",
    );
    const score = panelElement("p", "originlens-panel__score", `${percent}%`);
    score.append(panelElement("span", "", " AI evidence"));
    const note = panelElement(
      "p",
      "originlens-panel__note",
      "This score is a detector signal, not proof. Novel generators, edits, screenshots, and heavy compression can change it.",
    );

    const facts = panelElement("dl", "originlens-panel__facts");
    for (const [term, value] of [
      ["Decision line", `${Math.round(settings.threshold * 100)}%`],
      ["Runtime", (record.result.ep || "local").toUpperCase()],
      ["Processing", "On this device"],
      ["Time", Number.isFinite(record.result.ms) ? `${record.result.ms} ms` : "—"],
    ]) {
      facts.append(panelElement("dt", "", term), panelElement("dd", "", value));
    }

    panel.append(eyebrow, heading, score, note, facts);

    if (record.result.evidence?.length) {
      const evidenceHeading = panelElement("h3", "originlens-panel__subhead", "Unverified embedded claims");
      const list = panelElement("ul", "originlens-panel__evidence");
      for (const item of record.result.evidence) {
        list.append(panelElement("li", "", item.label || item.reason || "Embedded generator evidence"));
      }
      panel.append(evidenceHeading, list);
    }

    if (settings.blur && state === "flagged") {
      const reveal = panelElement(
        "button",
        "originlens-panel__action",
        record.revealed ? "Restore protective blur" : "Reveal this image",
      );
      reveal.type = "button";
      reveal.addEventListener("click", (event) => {
        event.stopPropagation();
        record.revealed = !record.revealed;
        image.classList.toggle("originlens-blurred", !record.revealed);
        buildPanel(image, record, state, percent);
        record.panel.hidden = false;
        positionOverlay(image, record);
      });
      panel.append(reveal);
    }
  }

  function buildErrorPanel(image, record, message) {
    const panel = record.panel;
    panel.replaceChildren(
      panelElement("p", "originlens-panel__eyebrow", "ORIGINLENS · LOCAL ANALYSIS"),
      panelElement("h2", "originlens-panel__title", "Image not scored"),
      panelElement("p", "originlens-panel__note", message),
    );
    const retry = panelElement("button", "originlens-panel__action", "Try again");
    retry.type = "button";
    retry.addEventListener("click", async (event) => {
      event.stopPropagation();
      record.status = "new";
      record.panel.hidden = true;
      await requestAnalysis(image, true);
    });
    panel.append(retry);
  }

  function togglePanel(image, record) {
    if (activePanel && activePanel !== record.panel) activePanel.hidden = true;
    record.panel.hidden = !record.panel.hidden;
    activePanel = record.panel.hidden ? undefined : record.panel;
    positionOverlay(image, record);
  }

  async function requestAnalysis(image, force = false) {
    if (!settings.enabled || !eligible(image)) return;
    const source = imageSource(image);
    const record = ensureRecord(image);

    if (!force && record.source === source && ["pending", "scored"].includes(record.status)) {
      positionOverlay(image, record);
      return;
    }

    record.source = source;
    record.revealed = false;
    renderPending(image, record);

    try {
      let fallback = source.startsWith("blob:") ? await fallbackDataUrl(image, source) : undefined;
      let response = await chrome.runtime.sendMessage({
        kind: "originlens:analyze",
        source,
        fallbackDataUrl: fallback,
      });
      if (!response?.ok && !fallback && /could not be read/i.test(response?.error || "")) {
        fallback = await fallbackDataUrl(image, source);
        if (fallback) {
          response = await chrome.runtime.sendMessage({
            kind: "originlens:analyze",
            source: fallback,
          });
        }
      }
      if (record.source !== source) return;
      if (response?.ok && typeof response.score === "number") {
        renderScore(image, record, response);
      } else {
        renderError(image, record, response?.error || "The local detector could not read this image.");
      }
    } catch {
      if (record.source === source) {
        renderError(image, record, "The extension restarted before analysis completed. Try again.");
      }
    }
  }

  function handleIntersections(entries) {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const image = entry.target;
      if (image.complete && image.naturalWidth) {
        requestAnalysis(image);
      } else {
        image.addEventListener("load", () => requestAnalysis(image), { once: true });
      }
    }
  }

  function observeImage(image) {
    intersectionObserver.observe(image);
  }

  function observeRoot(root) {
    if (!root || observedRoots.has(root)) return;
    observedRoots.add(root);

    root.querySelectorAll?.("img").forEach(observeImage);
    root.querySelectorAll?.("*").forEach((element) => {
      if (element.shadowRoot) observeRoot(element.shadowRoot);
    });

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "attributes" && mutation.target.tagName === "IMG") {
          const image = mutation.target;
          const record = records.get(image);
          if (record && record.source !== imageSource(image)) {
            record.status = "new";
            record.source = "";
          }
          observeImage(image);
        }

        for (const node of mutation.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (node.tagName === "IMG") observeImage(node);
          node.querySelectorAll?.("img").forEach(observeImage);
          if (node.shadowRoot) observeRoot(node.shadowRoot);
          node.querySelectorAll?.("*").forEach((element) => {
            if (element.shadowRoot) observeRoot(element.shadowRoot);
          });
        }
      }
    });

    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "srcset", "sizes"],
    });
    mutationObservers.add(observer);
  }

  function computeStats() {
    const stats = { analyzed: 0, flagged: 0, errors: 0, pending: 0 };
    if (!settings.enabled) return stats;
    for (const [image, record] of records) {
      if (!image.isConnected) continue;
      if (record.status === "scored") {
        stats.analyzed++;
        if (record.result.score >= settings.threshold) stats.flagged++;
      } else if (record.status === "error") {
        stats.errors++;
      } else if (record.status === "pending") {
        stats.pending++;
      }
    }
    return stats;
  }

  function scheduleStats() {
    clearTimeout(statsTimer);
    statsTimer = setTimeout(() => {
      chrome.runtime.sendMessage({ kind: "originlens:page-update", stats: computeStats() }).catch(() => {});
    }, 80);
  }

  function scheduleLayout() {
    if (layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => {
      for (const [image, record] of records) {
        if (!image.isConnected) {
          record.badge.remove();
          record.panel.remove();
          records.delete(image);
          continue;
        }
        positionOverlay(image, record);
      }
      layoutQueued = false;
    });
  }

  function rescan() {
    for (const [image, record] of records) {
      record.status = "new";
      record.source = "";
      record.result = null;
      record.revealed = false;
      image.classList.remove("originlens-blurred");
      intersectionObserver.observe(image);
    }
    observeRoot(document);
  }

  function start() {
    if (running) return;
    running = true;
    observeRoot(document);
    window.addEventListener("scroll", scheduleLayout, { passive: true });
    window.addEventListener("resize", scheduleLayout, { passive: true });
    scheduleStats();
  }

  function stop() {
    running = false;
    intersectionObserver.disconnect();
    for (const observer of mutationObservers) observer.disconnect();
    mutationObservers.clear();
    observedRoots = new WeakSet();
    for (const [image, record] of records) {
      record.badge.hidden = true;
      record.panel.hidden = true;
      image.classList.remove("originlens-blurred");
    }
    activePanel = undefined;
    scheduleStats();
  }

  document.addEventListener("click", (event) => {
    if (!activePanel || activePanel.hidden) return;
    if (activePanel.contains(event.target) || event.target.closest?.(".originlens-badge")) return;
    activePanel.hidden = true;
    activePanel = undefined;
  }, true);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && activePanel) {
      activePanel.hidden = true;
      activePanel = undefined;
    }
  });

  setInterval(scheduleLayout, 2_000);
})();
