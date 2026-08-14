# POIDH bounty #323 compliance matrix

This matrix maps the public bounty requirements to implementation and
verification evidence in OriginLens 1.0.0.

| Requirement | Implementation | Verification |
|---|---|---|
| MIT licensed | Root [LICENSE](LICENSE) retains upstream copyright and grants MIT terms | License is committed with source |
| Chrome Manifest V3 | `manifest_version: 3`, module service worker, offscreen inference document | `npm run verify` |
| Fully in-browser inference | Preprocessing and ONNX Runtime Web execute in the offscreen extension document | WebGPU and WASM E2E tests |
| WebGPU/WASM/WebGL | Real WebGPU session is attempted first; SIMD WASM is the automatic fallback | E2E run with and without GPU |
| No cloud/API/local server | No inference request leaves Chrome; no native messaging or server dependency | Manifest/CSP audit and [PRIVACY.md](PRIVACY.md) |
| Public weights downloaded once | Explicit setup downloads the documented GitHub release or accepts a local file | Public-download E2E plus local-file UI smoke |
| Completely offline afterward | Model is stored in OPFS; runtime JS/WASM and fonts are packaged; decoded same-origin pixels are a no-network image fallback | Server-shutdown/no-store offline smoke |
| No later inference-asset download | Runtime has exactly three pinned packaged files; model loads only from OPFS | Runtime lock and verifier |
| Automatically analyze webpage images | Content script discovers eligible `<img>` nodes at load, mutation, open shadow roots, and frames | Two-image automatic page smoke |
| Confidence on every analyzed image | Each completed record renders a numeric confidence badge; failures render an explicit error state | DOM UI smoke |
| 65% evaluation threshold | Default and documented operating point is exactly `0.65` | Compliance unit test |
| Reproducible build/install | Exact npm locks, pinned dependencies, build and install commands | Fresh `npm ci && npm run check` |
| Reproducible source | Model lineage, training/evaluation commands, preprocessing, calibration, and exact artifact identity are committed | [MODEL_CARD.md](MODEL_CARD.md), [training/README.md](training/README.md) |

## Clean-profile evaluation sequence

1. Build with `cd extension && npm ci && npm run check`.
2. Load the unpacked `extension/` directory in a new Chrome profile.
3. Complete setup once using the pinned model.
4. Confirm the setup view reports the active local backend.
5. Disconnect the network or block localhost and all non-page inference endpoints.
6. Visit the evaluator's image pages.
7. Read the numeric badge on each analyzed image at the default 65% threshold.

## Observable privacy invariants

- No telemetry or cloud endpoint is configured.
- No remotely hosted script, stylesheet, font, or WASM module is referenced.
- The model byte count and SHA-256 are checked before OPFS persistence.
- Metadata absence never increases the real-image score.
- Unverified C2PA/PNG strings never change the model score or bypass inference.
- Cache size and metadata scan length are bounded.
- Image fetch time, encoded bytes, dimensions, URL size, and full analysis
  concurrency are bounded.
- Backend names are shown in the evidence panel so fallback behavior is visible.

## Known scope boundaries

The extension analyzes eligible HTML image elements, not CSS backgrounds,
canvas, video, PDF rendering, or closed shadow roots. This is an explicit product
boundary rather than an undisclosed failure. See [README.md](README.md) and
[MODEL_CARD.md](MODEL_CARD.md) for decision-risk limitations.
