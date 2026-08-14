# Evaluation record

This document separates three different kinds of evidence. Keeping that boundary
explicit prevents a small integration test from being mistaken for a model
benchmark.

## 1. Held-out proxy benchmark — upstream model evidence

The pinned `ft1_best_fp16.onnx` weight was trained and evaluated by the upstream
Sieve project. Its fixed 0.65 operating point was selected across clean, web, and
hard held-out groups while constraining real-image recall to at least 95%.

The 36,384-image proxy benchmark was disjoint from training and contained:

- SynthBuster: nine commercial 2023 generators, unseen during fine-tuning.
- OpenFake test: frontier generators through 2026.
- OpenFake reddit: in-the-wild images, unseen during fine-tuning.
- COCO val2017 and OpenFake real images.

| Condition | Balanced accuracy | AI recall | Real-photo accuracy |
|---|---:|---:|---:|
| Clean | 91.3% | 85.6% | 97.1% |
| ≤768 px + JPEG q60 | 87.3% | 78.8% | 95.7% |
| ≤512 px + JPEG q40 | 84.6% | 74.1% | 95.0% |

Balanced accuracy is `(AI recall + real-photo recall) / 2`. These values are
reported by Sieve, not newly measured by this fork. The evaluation commands and
dataset materialization procedure are preserved in [training/README.md](training/README.md).

## 2. OriginLens browser regression smoke

The committed smoke set has 11 fixtures: six real-image fixtures and five
AI-image fixtures. It is intentionally small and is **not** evidence of general
accuracy. Its purpose is to detect changes in preprocessing, calibration, model
loading, and extension messaging.

At the fixed 0.65 threshold in Chrome for Testing 152:

| Backend | TN | FP | FN | TP | Decision agreement |
|---|---:|---:|---:|---:|---:|
| WebGPU | 6 | 0 | 0 | 5 | reference |
| WASM SIMD | 6 | 0 | 0 | 5 | 11/11 with WebGPU |

The maximum observed absolute score difference between WebGPU and WASM was
0.0047, with no threshold decision changes. One Apple Silicon run measured
46 ms/image for WebGPU and 592 ms/image for WASM, including queueing and setup
overhead. Timings are environment-specific and are not performance guarantees.

The tracked [eval/e2e/scores.json](eval/e2e/scores.json) is the WebGPU regression
reference. The runner no longer overwrites it unless `--out` is explicitly set.

## 3. UI and policy verification

`npm run ui` launches the unpacked MV3 extension, imports the exact pinned
model, blocks non-localhost requests, and checks:

- setup, popup, and options layout without horizontal overflow;
- 320 px layouts at 200% root text size;
- 44×44 minimum pointer targets and a 600 px popup height ceiling;
- successful local font loading;
- labelled interactive controls;
- two automatic in-page image analyses;
- keyboard/click-accessible evidence panel;
- visible evidence disclaimer;
- zero page exceptions or console errors.

`npm run verify` checks manifest version, permission shape, local-only extension
scripts, the exact runtime file set and hashes, model URL/size/hash, and icon
dimensions. Unit tests exercise manifest compliance, transactional model
activation, runtime rehashing, local-only preferences, resource limits, and
bounded non-decisive metadata parsing.

`npm run offline` first decodes two `Cache-Control: no-store` images with
scoring disabled, stops their HTTP server, then enables OriginLens. Both images
must be scored from their already-decoded pixels while the closed server can
serve zero post-disconnect image bytes.

`npm run e2e -- --download --headless` exercises the public setup button rather
than file import, including the release redirect, exact byte count, SHA-256,
transactional OPFS activation, runtime rehash, and subsequent inference.

## Reproduce

```bash
cd extension
npm ci
npm run check

cd ../eval/e2e
npm ci
npx puppeteer browsers install chrome
npm run e2e -- --download --headless
npm run e2e -- --model /absolute/path/to/ft1_best_fp16.onnx --headless
npm run e2e -- --model /absolute/path/to/ft1_best_fp16.onnx --headless --disable-gpu
npm run offline -- --model /absolute/path/to/ft1_best_fp16.onnx
npm run ui -- --model /absolute/path/to/ft1_best_fp16.onnx
```

To save a new result file, add `--out /absolute/path/result.json`.

## Non-claims

The 11-fixture smoke set is not a representative benchmark, does not measure
demographic parity, and must not be used to claim 100% real-world accuracy. The
larger upstream proxy is diverse but still cannot predict every future generator
or transformation. No detector should be treated as a universal truth oracle.
