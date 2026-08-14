# Third-party notices

OriginLens preserves upstream attribution and does not claim exclusive ownership
of inherited code, models, fonts, datasets, or test fixtures.

## Runtime and model

| Component | Use | License / notice |
|---|---|---|
| [Sieve](https://github.com/Phineas1500/sieve-ai-image-detector) | Base extension architecture, FT1 model, training/evaluation pipeline, regression fixtures | MIT; Copyright © 2026 Sriram Kiron. The notice is preserved in [LICENSE](LICENSE). |
| [Community Forensics](https://github.com/JeongsooP/Community-Forensics) | Base ViT-S/16 checkpoint and research method | MIT; Jeongsoo Park and Andrew Owens. See the [model card](https://huggingface.co/OwensLab/commfor-model-384) and [paper](https://arxiv.org/abs/2411.04125). |
| [ONNX Runtime Web 1.22.0](https://github.com/microsoft/onnxruntime) | Packaged WebGPU and WebAssembly inference runtime | MIT; Copyright © Microsoft Corporation. Bundled files retain applicable license comments and notices. |

The FT1 weight is fetched from Sieve's public MIT release. OriginLens pins but
does not relicense that artifact.

## Fonts

| Font | Use | License |
|---|---|---|
| [Atkinson Hyperlegible Next](https://github.com/google/fonts/tree/main/ofl/atkinsonhyperlegiblenext) | UI sans-serif | SIL Open Font License 1.1 |
| [Literata](https://github.com/google/fonts/tree/main/ofl/literata) | Editorial display serif | SIL Open Font License 1.1 |

The complete license texts are packaged in
`extension/fonts/licenses/Atkinson-Hyperlegible-Next-OFL.txt` and
`extension/fonts/licenses/Literata-OFL.txt`.

## Design reference

[Beautiful UI](https://www.beautifului.dev/) informed the interaction patterns
and visual language of the OriginLens interface. OriginLens uses its own plain
HTML/CSS implementation and ships no remote UI dependency. Beautiful UI is MIT
licensed; Copyright © 2026 Shane Levine.

## Evaluation data

Training and large-benchmark images are not bundled with the extension.
Materialization commands reference OpenFake, SynthBuster, COCO, and WikiArt;
each dataset and source image retains its own terms. See
[training/README.md](training/README.md) before downloading or redistributing
those datasets.

The small committed browser regression fixtures were inherited from Sieve and
are retained only to test deterministic integration behavior. They are not
represented as an independently licensed training corpus or as a general
accuracy benchmark.

## Development-only dependency

[Puppeteer](https://github.com/puppeteer/puppeteer) is used only by the E2E test
harness and is licensed under Apache License 2.0. It is not included in the
extension runtime.

If an attribution is incomplete, please open an issue or private security
advisory with the affected file and provenance information so it can be corrected.
