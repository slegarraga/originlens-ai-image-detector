# Privacy statement

OriginLens is designed so that image analysis does not require a service operator.
There is no OriginLens account, analytics service, advertising identifier,
telemetry endpoint, cloud inference API, or local companion server.

## Data processed

The extension reads:

- the URL and pixels of eligible webpage `<img>` elements;
- up to a bounded prefix of image bytes for unverified metadata hints;
- image dimensions and visibility;
- local user settings such as enabled state, minimum size, blur preference, and
  display threshold.

Pixels and metadata are processed inside Chrome. OriginLens does not send them to
the project author or any third party.

## Network behavior

There is one inference-asset network action: during explicit setup, OriginLens
downloads the public, pinned ONNX weight from its documented GitHub release.
Before storage it verifies both the expected 43,779,538-byte length and SHA-256
digest. Users may instead select the exact file from disk.

ONNX Runtime JavaScript and WASM files are packaged with the extension. After the
model is stored in OPFS, no model, runtime, configuration, font, or inference
asset is downloaded. Reading an image from its existing webpage URL may cause
Chrome to request that image from the website itself; it is never proxied through
an OriginLens service. If that local read fails after a page goes offline,
OriginLens attempts to rasterize the pixels already decoded in the page and
retries locally. Browser cross-origin canvas rules may prevent that fallback for
some images; the UI then shows an explicit read error.

There is no remote code execution. Manifest V3 content security policy limits
extension scripts to packaged local resources.

## Local storage

- OPFS stores the verified model.
- `chrome.storage.local` stores user preferences and lightweight setup state.
- The service worker maintains a bounded in-memory LRU result cache of at most
  1,024 immutable data/blob entries. HTTP(S) URL results are not persistently
  cached because content at a URL can change. Nothing is synchronized to an
  account.

The options page can clear cached results. Removing the extension deletes its
extension-scoped storage according to Chrome behavior.

## Permissions

| Permission | Reason |
|---|---|
| `storage` | Save local preferences and setup state |
| `offscreen` | Keep the local inference document available under MV3 |
| `unlimitedStorage` | Reliably retain the 43.8 MB model in OPFS |
| `http://*/*`, `https://*/*` | Discover and read ordinary webpage images |

OriginLens does not request history, tabs, cookies, identity, geolocation,
clipboard, downloads, native messaging, or externally connectable access.

## Verification

Review [extension/manifest.json](extension/manifest.json), search the source for
`fetch(`, and run `npm run verify` in `extension/`. The expected network
destinations are the explicit setup model URL and the source URLs of images on
pages being inspected.

Security issues should be reported through a private GitHub security advisory
rather than a public issue.
