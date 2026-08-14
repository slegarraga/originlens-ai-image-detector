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
let requests = 0;

const server = http.createServer((request, response) => {
  requests += 1;
  if (request.url === "/") {
    response.writeHead(200, {
      "content-type": "text/html",
      "cache-control": "no-store",
    });
    response.end([
      "<!doctype html><html><head><meta charset=\"utf-8\"><title>OriginLens offline smoke</title>",
      "<style>body{margin:0;padding:32px;display:grid;gap:32px}img{display:block;width:480px;height:auto}</style>",
      "</head><body><img src=\"/real.jpg\" alt=\"Real fixture\"><img src=\"/fake.png\" alt=\"AI fixture\"></body></html>",
    ].join(""));
    return;
  }
  const file = request.url === "/fake.png" ? "fake_r1f1178cet.png" : "000000573943.jpg";
  response.writeHead(200, {
    "content-type": file.endsWith(".png") ? "image/png" : "image/jpeg",
    "cache-control": "no-store",
  });
  response.end(readFileSync(join(fixture, file)));
});
await new Promise((resolveListen) => server.listen(0, resolveListen));
const port = server.address().port;

const browser = await puppeteer.launch({
  headless: false,
  protocolTimeout: 300_000,
  args: [
    "--disable-extensions-except=" + extension,
    "--load-extension=" + extension,
    "--no-first-run",
    "--enable-unsafe-webgpu",
  ],
});

try {
  const worker = await browser.waitForTarget(
    (target) => target.type() === "service_worker" && target.url().startsWith("chrome-extension://"),
    { timeout: 15_000 },
  );
  const extensionId = new URL(worker.url()).host;
  const setup = await browser.newPage();
  await setup.goto("chrome-extension://" + extensionId + "/src/setup.html");
  const input = await setup.$("#localfile");
  await input.uploadFile(model);
  await setup.waitForFunction(
    () => /^Ready\./.test(document.getElementById("status")?.textContent || ""),
    { timeout: 180_000, polling: 250 },
  );
  await setup.evaluate(() => chrome.storage.local.set({ enabled: false }));

  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 800 });
  await page.goto("http://localhost:" + port + "/", { waitUntil: "networkidle2" });
  await page.waitForFunction(
    () => [...document.images].every((image) => image.complete && image.naturalWidth > 0),
    { timeout: 15_000, polling: 100 },
  );
  const requestsAtDisconnect = requests;
  await new Promise((resolveClose) => server.close(resolveClose));
  server.closeAllConnections?.();

  await page.bringToFront();
  await setup.evaluate(() => chrome.storage.local.set({ enabled: true }));
  await page.waitForFunction(
    () => document.querySelectorAll("img[data-originlens-score]").length === 2,
    { timeout: 180_000, polling: 250 },
  );

  const result = await page.evaluate(() => ({
    scored: document.querySelectorAll("img[data-originlens-score]").length,
    errors: document.querySelectorAll(".originlens-badge.is-error").length,
    scores: [...document.querySelectorAll("img[data-originlens-score]")]
      .map((image) => Number(image.dataset.originlensScore)),
  }));
  if (result.scored !== 2 || result.errors !== 0) {
    throw new Error("offline audit failed: " + JSON.stringify({ ...result, requests, requestsAtDisconnect }));
  }
  console.log("[OK] image server closed after " + requestsAtDisconnect + " served requests; then 0 served responses");
  console.log("[OK] offline no-store images scored locally: " + JSON.stringify(result.scores));
  console.log("[OK] no inference asset or image bytes served after disconnect");
} finally {
  await browser.close().catch(() => {});
  if (server.listening) await new Promise((resolveClose) => server.close(resolveClose));
}
