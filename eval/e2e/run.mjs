// End-to-end harness: loads the extension into a real Chrome via Puppeteer,
// installs a model through the setup page, serves a page of test images, and
// collects per-image scores from the extension's DOM annotations.
//
// Usage:
//   node run.mjs --model ../../dev_model/ft1_best_fp16.onnx \
//                --images ./sample_images [--out scores.json] [--headless]
//   node run.mjs --download --headless
//
// Optional output: JSON array of {file, score} — diffable against the Python
// pipeline's scores for the same files to verify preprocessing parity.

import http from "node:http";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

const here = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, arr) =>
    a.startsWith("--") ? [a.slice(2), arr[i + 1]?.startsWith("--") || arr[i + 1] === undefined ? true : arr[i + 1]] : null
  ).filter(Boolean)
);

const MODEL = resolve(here, args.model || "../../dev_model/commfor-model-384.onnx");
const IMAGES = resolve(here, args.images || "./sample_images");
const OUT = args.out ? resolve(here, args.out) : null;
const EXT = resolve(here, args.extension || "../../extension");

const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const files = readdirSync(IMAGES).filter((f) => MIME[extname(f).toLowerCase()]);
if (!files.length) throw new Error(`no images found in ${IMAGES}`);
console.log(`serving ${files.length} images from ${IMAGES}`);

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);
  if (url === "/") {
    const body = files
      .map((f) => `<figure><img src="/img/${encodeURIComponent(f)}" data-file="${f}" loading="eager"><figcaption>${f}</figcaption></figure>`)
      .join("\n");
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><meta charset="utf-8"><title>OriginLens e2e</title>
      <style>figure{margin:20px}img{max-width:480px;display:block}</style>${body}`);
  } else if (url.startsWith("/img/")) {
    try {
      const data = readFileSync(join(IMAGES, url.slice(5)));
      res.writeHead(200, { "content-type": MIME[extname(url).toLowerCase()] || "application/octet-stream" });
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  } else res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

const chromeArgs = [
  `--disable-extensions-except=${EXT}`,
  `--load-extension=${EXT}`,
  "--no-first-run",
  "--enable-unsafe-webgpu",
];
if (args["disable-gpu"]) chromeArgs.push("--disable-gpu");

const browser = await puppeteer.launch({
  headless: !!args.headless, // new headless supports extensions; headful for WebGPU on macOS
  protocolTimeout: 900000,
  args: chromeArgs,
});

try {
  // find the extension id via the service worker target
  const swTarget = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().includes("chrome-extension://"), { timeout: 15000 });
  const extId = new URL(swTarget.url()).host;
  console.log(`extension loaded: ${extId}`);

// install the model through the setup page's local-file input
  const setup = await browser.newPage();
  setup.on("console", (m) => console.log(`[setup:${m.type()}]`, m.text()));
  setup.on("pageerror", (e) => console.log("[setup:pageerror]", e.message));
  await setup.goto(`chrome-extension://${extId}/src/setup.html`);
  if (args.download) {
    // DOM click avoids coupling the harness to a long-running async handler.
    await setup.evaluate(() => document.getElementById("download").click());
  } else {
    const fileInput = await setup.$("#localfile");
    await fileInput.uploadFile(MODEL);
  }
  const setupStatus = await waitForSetupStatus(setup, 240_000);
  console.log(`setup: ${setupStatus}`);
  if (!/^Ready\./.test(setupStatus)) throw new Error("model setup failed");

// open the test page and let the extension analyze everything
  const page = await browser.newPage();
  await page.goto(`http://localhost:${port}/`, { waitUntil: "networkidle2" });

// scroll through to trigger IntersectionObserver on all images
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 600) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
    window.scrollTo(0, 0);
  });

  const t0 = Date.now();
  await page.waitForFunction(
    (n) => document.querySelectorAll("img[data-originlens-score]").length >= n,
    { timeout: 600000, polling: 500 },
    files.length
  );
  const elapsed = Date.now() - t0;

  const results = await page.$$eval("img[data-originlens-score]", (imgs) =>
    imgs.map((img) => ({ file: img.dataset.file, score: Number(img.dataset.originlensScore) }))
  );
  console.log(`analyzed ${results.length} images in ${(elapsed / 1000).toFixed(1)}s (${(elapsed / results.length).toFixed(0)}ms/img incl. queueing)`);
  for (const r of results) console.log(`  ${r.score.toFixed(4)}  ${r.file}`);

  if (OUT) {
    writeFileSync(OUT, JSON.stringify(results, null, 2));
    console.log(`wrote ${OUT}`);
  }
} finally {
  await browser.close().catch(() => {});
  server.close();
}

async function waitForSetupStatus(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let status = "";
  let nextProgressLog = 0;
  while (Date.now() < deadline) {
    status = await page.$eval("#status", (element) => element.textContent || "").catch(() => "");
    if (/Ready\.|failed|rejected|mismatch/i.test(status)) return status;
    if (Date.now() >= nextProgressLog) {
      console.log(`setup progress: ${status || "waiting for status"}`);
      nextProgressLog = Date.now() + 10_000;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  throw new Error(`setup timed out after ${timeoutMs} ms; last status: "${status}"`);
}
