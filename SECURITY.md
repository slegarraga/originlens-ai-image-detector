# Security policy

Please report vulnerabilities with GitHub's private **Report a vulnerability**
feature. Do not include exploit details, private browsing data, or unredacted
page content in a public issue.

## Supported release

The latest tagged 1.x release is supported. Development commits may change
without notice.

## Supply-chain invariants

- Setup accepts only the model URL, exact byte length, and SHA-256 recorded in
  `extension/model_manifest.json`.
- The build copies only the ONNX Runtime artifacts listed in
  `extension/runtime-lock.json`.
- Extension pages use packaged scripts and styles under a restrictive Manifest
  V3 content security policy.
- There is no remotely hosted executable code, native messaging, or externally
  connectable API.

Any change to model or runtime hashes should be treated as a security-sensitive
release change and independently reviewed.
