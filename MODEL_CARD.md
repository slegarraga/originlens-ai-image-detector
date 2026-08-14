# OriginLens FT1 model card

## Summary

OriginLens FT1 is a binary image classifier used to estimate whether a webpage
image is likely AI-generated. It is a ViT-S/16 at 384×384 pixels, initialized
from the Community Forensics checkpoint and fine-tuned by the Sieve project for
robustness to recent generators and common web degradation.

The shipping artifact is ONNX opset 17 with FP16 weights and FP32 input/output
boundaries. OriginLens runs it locally with ONNX Runtime Web.

## Artifact identity

| Field | Value |
|---|---|
| Version | `originlens-ft1-2026-08-13` |
| Filename | `ft1_best_fp16.onnx` |
| Bytes | `43,779,538` |
| SHA-256 | `87277637277f7d4f82222f0aaf1b4b114132ca13e5e4f02f71a65693e9606aed` |
| License asserted upstream | MIT |
| Base checkpoint | `OwensLab/commfor-model-384` |

Setup accepts only this exact byte length and digest.

## Intended use

The model is intended for low-stakes, assistive inspection of ordinary images in
Chrome. The output can support research, media literacy, trust-and-safety review,
and personal browsing when combined with provenance and human judgment.

It is not intended to establish authorship, authenticity, fraud, identity, or
intent. It must not be the sole input to consequential moderation, legal,
employment, education, insurance, credit, or safety decisions.

## Input and output

1. Resize the shorter side to 440 pixels with browser canvas interpolation.
2. Center-crop to 384×384.
3. Convert RGB channels to CHW float32.
4. Normalize with ImageNet mean `[0.485, 0.456, 0.406]` and standard deviation
   `[0.229, 0.224, 0.225]`.
5. Convert the output logit to confidence with sigmoid temperature 1 and bias
   0.88.

The default decision threshold is 0.65. User-adjusted UI sensitivity does not
change the underlying score.

## Lineage and training

The base is the MIT-licensed Community Forensics ViT-S/16 by Jeongsoo Park and
Andrew Owens (CVPR 2025). Sieve FT1 was fine-tuned for 4,500 steps with balanced
real/fake sampling:

- approximately 108k fake samples from the OpenFake training subset, capped by
  generator and spanning roughly 80 generator families through 2026;
- approximately 263k real samples from OpenFake real sources, COCO train2017,
  and WikiArt paintings as stylized hard negatives;
- rescaling, interpolation changes, one or two JPEG re-encodes, crop, and
  horizontal-flip augmentation.

Calibration used an OpenFake validation mixture of clean/web/hard degradation.
Dataset images are not shipped with the extension. Their original licenses
continue to apply. See [training/README.md](training/README.md) for commands,
parameters, and dataset references.

## Evaluation

The upstream held-out 36,384-image proxy reports balanced accuracy of 91.3% on
clean images, 87.3% after ≤768 px/JPEG q60 degradation, and 84.6% after
≤512 px/JPEG q40 degradation at threshold 0.65. See [BENCHMARK.md](BENCHMARK.md)
for provenance and the separate OriginLens integration evidence.

## Metadata interaction

OriginLens scans a bounded byte prefix for C2PA and PNG generator strings, then
labels any match as an **unverified embedded claim**. Raw strings are trivially
editable, so they never change the neural score and never bypass inference.
Missing metadata is not real-image evidence. Cryptographic C2PA signature and
trust-chain validation are outside the 1.0 scope.

## Limitations and foreseeable failures

- Future or unseen generators may evade detection.
- Compression, cropping, screenshots, filters, upscaling, and compositing can
  change the score in either direction.
- Digital art, renders, illustrations, scans, and heavily processed photographs
  may resemble training artifacts.
- Dataset composition may encode geographic, cultural, device, subject, and
  aesthetic skews. Subgroup parity has not been established.
- Confidence is a calibrated model score, not a probability that can be applied
  universally across every website or population.
- C2PA and generator metadata can be stripped, forged, or modified.

## Update policy

Changing model bytes, preprocessing, calibration, or threshold requires a new
version, digest, regression comparison, and model-card update. OriginLens never
silently accepts a replacement at the pinned URL.
