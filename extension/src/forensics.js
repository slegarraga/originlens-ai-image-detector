// Bounded, non-decisive metadata hints.
//
// These checks surface embedded claims alongside the neural score. They never
// change that score or bypass inference because raw metadata strings are not a
// substitute for C2PA signature and trust-chain validation. Missing metadata
// never counts as evidence that an image is real.

const MAX_SCAN_BYTES = 1_048_576;
const C2PA_TRAINED = ascii("http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia");
const C2PA_COMPOSITE = ascii("compositeWithTrainedAlgorithmicMedia");
const PNG_PARAMETERS = [ascii("tEXtparameters\0"), ascii("iTXtparameters\0")];
const PNG_PROMPT = [ascii("tEXtprompt\0"), ascii("iTXtprompt\0")];
const PNG_WORKFLOW = [ascii("tEXtworkflow\0"), ascii("iTXtworkflow\0")];

function ascii(value) {
  return Uint8Array.from(value, (character) => character.charCodeAt(0) & 0xff);
}

function indexOfBytes(haystack, needle, from = 0) {
  if (!needle.length || needle.length > haystack.length) return -1;
  const last = haystack.length - needle.length;
  outer: for (let index = Math.max(0, from); index <= last; index++) {
    if (haystack[index] !== needle[0]) continue;
    for (let offset = 1; offset < needle.length; offset++) {
      if (haystack[index + offset] !== needle[offset]) continue outer;
    }
    return index;
  }
  return -1;
}

function decodeWindow(bytes, start, length = 65_536) {
  const end = Math.min(bytes.length, Math.max(0, start) + length);
  return new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, start), end)).toLowerCase();
}

function evidence(reason, label, kind) {
  return { reason, label, kind, verification: "unverified" };
}

function findFirst(bytes, patterns) {
  for (const pattern of patterns) {
    const index = indexOfBytes(bytes, pattern);
    if (index >= 0) return index + pattern.length;
  }
  return -1;
}

/**
 * Inspect a bounded byte prefix for unverified embedded generator claims.
 *
 * @param {Uint8Array|ArrayBuffer} input
 * @returns {{hit: boolean, reason?: string, evidence: Array<object>}}
 */
export function sniffMetadata(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  const head = bytes.length > MAX_SCAN_BYTES ? bytes.subarray(0, MAX_SCAN_BYTES) : bytes;

  if (indexOfBytes(head, C2PA_TRAINED) >= 0) {
    const item = evidence(
      "c2pa:trainedAlgorithmicMedia",
      "Unverified embedded C2PA claim: trained-algorithmic media",
      "provenance",
    );
    return { hit: true, reason: item.reason, evidence: [item] };
  }

  if (indexOfBytes(head, C2PA_COMPOSITE) >= 0) {
    const item = evidence(
      "c2pa:compositeWithTrainedAlgorithmicMedia",
      "Unverified embedded C2PA claim: AI-composited image",
      "provenance",
    );
    return { hit: true, reason: item.reason, evidence: [item] };
  }

  const parametersAt = findFirst(head, PNG_PARAMETERS);
  if (parametersAt >= 0) {
    const payload = decodeWindow(head, parametersAt);
    const tokens = ["steps:", "sampler:", "cfg scale:", "seed:", "model hash:"];
    const matches = tokens.reduce((count, token) => count + Number(payload.includes(token)), 0);
    if (matches >= 2) {
      const item = evidence(
        "png:sd-parameters",
        "Unverified embedded Stable Diffusion parameters",
        "metadata",
      );
      return { hit: true, reason: item.reason, evidence: [item] };
    }
  }

  for (const [patterns, reason, label] of [
    [PNG_WORKFLOW, "png:comfyui-workflow", "Embedded ComfyUI workflow"],
    [PNG_PROMPT, "png:comfyui-prompt", "Embedded ComfyUI prompt graph"],
  ]) {
    const payloadAt = findFirst(head, patterns);
    if (payloadAt < 0) continue;
    const payload = decodeWindow(head, payloadAt);
    if (payload.includes("class_type") || payload.includes("ksampler")) {
      const item = evidence(reason, `Unverified ${label.toLowerCase()}`, "metadata");
      return { hit: true, reason: item.reason, evidence: [item] };
    }
  }

  return { hit: false, evidence: [] };
}

export const FORENSICS_LIMIT_BYTES = MAX_SCAN_BYTES;
