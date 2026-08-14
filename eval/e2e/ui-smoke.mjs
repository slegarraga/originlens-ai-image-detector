import http from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).map((value, index, all) =>
    value.startsWith("--") ? [value.slice(2), all[index + 1]] : null,
  ).filter(Boolean),
);
const model = resolve(here, args.model || "../../dev_model/ft1_best_fp16.onnx");
const extension = resolve(here, args.extension || "../../extension");
const fixture = join(here, "sample_images");

const server = http.createServer((request, response) => {
  const path = request.url === "/fake.png" ? "fake_r1f1178cet.png" : "000000573943.jpg";
  if (request.url === "/") {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><html><head><meta charset="utf-8"><title>OriginLens UI smoke</title>
      <style>body{margin:0;padding:32px;display:grid;gap:32px}img{display:block;width:480px;height:auto}</style>
      </head><body><img src="/real.jpg" alt="Real fixture"><img src="/fake.png" alt="AI fixture"></body></html>`);
    return;
  }
  response.writeHead(200, { "content-type": path.endsWith(".png") ? "image/png" : "image/jpeg" });
  const bytes = readFileSync(join(fixture, path));
  response.end(path.endsWith(".png") ? bytes : Buffer.concat([
    bytes,
    Buffer.from("\nhttp://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"),
  ]));
});
await new Promise((resolveListen) => server.listen(0, resolveListen));
const port = server.address().port;

const browser = await puppeteer.launch({
  headless: false,
  protocolTimeout: 300_000,
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    "--no-first-run",
    "--enable-unsafe-webgpu",
    "--host-resolver-rules=MAP * 0.0.0.0,EXCLUDE localhost,EXCLUDE 127.0.0.1",
  ],
});

try {
  const browserErrors = [];
  const auditedPage = async (label) => {
    const target = await browser.newPage();
    target.on("pageerror", (error) => browserErrors.push(`${label}: ${error.message}`));
    target.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(`${label}: ${message.text()}`);
    });
    return target;
  };
  const worker = await browser.waitForTarget(
    (target) => target.type() === "service_worker" && target.url().startsWith("chrome-extension://"),
    { timeout: 15_000 },
  );
  const extensionId = new URL(worker.url()).host;

  const setup = await auditedPage("setup");
  await setup.setViewport({ width: 1280, height: 820 });
  await setup.goto(`chrome-extension://${extensionId}/src/setup.html`);
  const input = await setup.$("#localfile");
  await input.uploadFile(model);
  await setup.waitForFunction(
    () => /^Ready\./.test(document.getElementById("status")?.textContent || ""),
    { timeout: 120_000, polling: 250 },
  );

  const setupAudit = await auditPage(setup, {
    heading: "#setup-title",
    minimumButtons: 1,
    expectFont: "Origin Sans",
  });

  const popup = await auditedPage("popup");
  await popup.setViewport({ width: 360, height: 620 });
  await popup.goto(`chrome-extension://${extensionId}/src/popup.html`);
  const popupAudit = await auditPage(popup, {
    heading: "h1.brand-lockup",
    minimumButtons: 3,
    expectFont: "Origin Sans",
    maximumBodyHeight: 600,
  });

  const options = await auditedPage("options");
  await options.setViewport({ width: 520, height: 820 });
  await options.goto(`chrome-extension://${extensionId}/src/options.html`);
  const optionsAudit = await auditPage(options, {
    heading: "#options-title",
    minimumButtons: 3,
    expectFont: "Origin Sans",
  });
  const responsiveAudit = {
    setup: await auditNarrowZoom(setup),
    options: await auditNarrowZoom(options),
  };

  const page = await auditedPage("content");
  await page.setViewport({ width: 1100, height: 800 });
  await page.goto(`http://localhost:${port}/`, { waitUntil: "networkidle2" });
  await page.waitForFunction(
    () => document.querySelectorAll("img[data-originlens-score]").length === 2,
    { timeout: 120_000, polling: 250 },
  );
  const overlayAudit = await page.evaluate(() => {
    const badges = [...document.querySelectorAll("button.originlens-badge")];
    badges[0]?.click();
    const panel = document.querySelector(".originlens-panel:not([hidden])");
    return {
      badgeCount: badges.length,
      labelledButtons: badges.filter((button) => button.getAttribute("aria-label")).length,
      panelVisible: Boolean(panel),
      evidenceDisclaimer: /not proof/i.test(panel?.textContent || ""),
      unverifiedClaim: /unverified embedded C2PA claim/i.test(panel?.textContent || ""),
      realScore: Number(document.querySelector('img[alt="Real fixture"]')?.dataset.originlensScore),
      fakeScore: Number(document.querySelector('img[alt="AI fixture"]')?.dataset.originlensScore),
      scoredImages: document.querySelectorAll("img[data-originlens-score]").length,
    };
  });
  assertAudit("setup", setupAudit);
  assertAudit("popup", popupAudit);
  assertAudit("options-mobile", optionsAudit);
  if (!responsiveAudit.setup || !responsiveAudit.options) {
    throw new Error(`narrow/zoom audit failed: ${JSON.stringify(responsiveAudit)}`);
  }
  if (browserErrors.length) {
    throw new Error(`browser console audit failed: ${browserErrors.join(" | ")}`);
  }
  if (
    overlayAudit.badgeCount !== 2 ||
    overlayAudit.labelledButtons !== 2 ||
    !overlayAudit.panelVisible ||
    !overlayAudit.evidenceDisclaimer ||
    !overlayAudit.unverifiedClaim ||
    !(overlayAudit.realScore < 0.65) ||
    !(overlayAudit.fakeScore >= 0.65) ||
    overlayAudit.scoredImages !== 2
  ) {
    throw new Error(`overlay audit failed: ${JSON.stringify(overlayAudit)}`);
  }

  console.log(`[OK] setup layout: ${JSON.stringify(setupAudit)}`);
  console.log(`[OK] popup layout: ${JSON.stringify(popupAudit)}`);
  console.log(`[OK] options 520px layout: ${JSON.stringify(optionsAudit)}`);
  console.log(`[OK] 320px + 200% text: ${JSON.stringify(responsiveAudit)}`);
  console.log(`[OK] in-page overlays: ${JSON.stringify(overlayAudit)}`);
  console.log("[OK] no browser page or console errors");
} finally {
  await browser.close();
  server.close();
}

async function auditPage(page, { heading, minimumButtons, expectFont, maximumBodyHeight = 1_000_000 }) {
  return page.evaluate(async ({ heading, minimumButtons, expectFont, maximumBodyHeight }) => {
    await document.fonts.ready;
    const target = document.querySelector(heading);
    const controls = [...document.querySelectorAll("button, input, select, textarea")];
    const pointerTargets = [...document.querySelectorAll("button, a[href], input, select, textarea, label.switch")]
      .filter((control) => !control.matches(".switch input"))
      .filter((control) => {
        const rect = control.getBoundingClientRect();
        const style = getComputedStyle(control);
        return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      });
    const unlabelled = controls.filter((control) => {
      if (control.type === "hidden") return false;
      if (control.tagName === "BUTTON") return !(control.textContent || control.getAttribute("aria-label"));
      return !(
        control.getAttribute("aria-label") ||
        control.closest("label") ||
        document.querySelector(`label[for="${control.id}"]`)
      );
    });
    return {
      noHorizontalOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      headingVisible: Boolean(target && target.getBoundingClientRect().height > 0),
      fontLoaded: Boolean(target && getComputedStyle(target).fontFamily.includes(expectFont)),
      buttons: document.querySelectorAll("button").length,
      unlabelledControls: unlabelled.length,
      undersizedTargets: pointerTargets.filter((control) => {
        const rect = control.getBoundingClientRect();
        return rect.width < 44 || rect.height < 44;
      }).length,
      bodyHeight: document.body.scrollHeight,
      maximumBodyHeight,
      minimumButtons,
    };
  }, { heading, minimumButtons, expectFont, maximumBodyHeight });
}

function assertAudit(name, audit) {
  if (
    !audit.noHorizontalOverflow ||
    !audit.headingVisible ||
    !audit.fontLoaded ||
    audit.buttons < audit.minimumButtons ||
    audit.unlabelledControls !== 0 ||
    audit.undersizedTargets !== 0 ||
    audit.bodyHeight > audit.maximumBodyHeight
  ) {
    throw new Error(`${name} audit failed: ${JSON.stringify(audit)}`);
  }
}

async function auditNarrowZoom(page) {
  await page.setViewport({ width: 320, height: 820 });
  return page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
    return document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1;
  });
}
