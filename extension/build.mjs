// Copies the ONNX Runtime Web runtime from node_modules into the extension.
// Everything the extension runs ships inside the extension directory —
// no CDN, no remote code.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "node_modules", "onnxruntime-web", "dist");
const dst = join(here, "vendor", "ort");

const required = [
  "ort.webgpu.min.js",
  "ort-wasm-simd-threaded.jsep.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
];

rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
for (const file of required) {
  const source = join(src, file);
  if (!existsSync(source)) throw new Error(`Missing pinned ONNX Runtime asset: ${file}`);
  cpSync(source, join(dst, file));
}
console.log(`copied ${required.length} required ONNX Runtime Web files -> vendor/ort/`);
