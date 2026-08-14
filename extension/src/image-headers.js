// Decode dimensions from bounded image headers before asking the browser to
// allocate a full bitmap. Unsupported or truncated headers are rejected safely.

const ascii = (bytes, offset, length) =>
  String.fromCharCode(...bytes.subarray(offset, offset + length));

const uint16be = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1];
const uint16le = (bytes, offset) => bytes[offset] | (bytes[offset + 1] << 8);
const uint24le = (bytes, offset) =>
  bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
const uint32be = (bytes, offset) =>
  (bytes[offset] * 0x1000000) +
  (bytes[offset + 1] << 16) +
  (bytes[offset + 2] << 8) +
  bytes[offset + 3];
const uint32le = (bytes, offset) =>
  bytes[offset] +
  (bytes[offset + 1] << 8) +
  (bytes[offset + 2] << 16) +
  (bytes[offset + 3] * 0x1000000);

function dimensions(width, height, format) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    return null;
  }
  return { width, height, format };
}

function sniffJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const startOfFrame = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
    0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
  ]);
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const segmentLength = uint16be(bytes, offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) break;
    if (startOfFrame.has(marker) && segmentLength >= 7) {
      return dimensions(uint16be(bytes, offset + 5), uint16be(bytes, offset + 3), "jpeg");
    }
    offset += segmentLength;
  }
  return null;
}

function sniffWebp(bytes) {
  if (
    bytes.length < 20 ||
    ascii(bytes, 0, 4) !== "RIFF" ||
    ascii(bytes, 8, 4) !== "WEBP"
  ) return null;

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = ascii(bytes, offset, 4);
    const chunkSize = uint32le(bytes, offset + 4);
    const payload = offset + 8;
    if (!Number.isSafeInteger(chunkSize) || payload + Math.min(chunkSize, 10) > bytes.length) break;

    if (type === "VP8X" && chunkSize >= 10 && payload + 10 <= bytes.length) {
      return dimensions(
        uint24le(bytes, payload + 4) + 1,
        uint24le(bytes, payload + 7) + 1,
        "webp",
      );
    }
    if (
      type === "VP8 " && chunkSize >= 10 && payload + 10 <= bytes.length &&
      bytes[payload + 3] === 0x9d && bytes[payload + 4] === 0x01 && bytes[payload + 5] === 0x2a
    ) {
      return dimensions(
        uint16le(bytes, payload + 6) & 0x3fff,
        uint16le(bytes, payload + 8) & 0x3fff,
        "webp",
      );
    }
    if (type === "VP8L" && chunkSize >= 5 && payload + 5 <= bytes.length && bytes[payload] === 0x2f) {
      const b0 = bytes[payload + 1];
      const b1 = bytes[payload + 2];
      const b2 = bytes[payload + 3];
      const b3 = bytes[payload + 4];
      return dimensions(
        1 + (((b1 & 0x3f) << 8) | b0),
        1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
        "webp",
      );
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    if (paddedSize <= 0 || payload + paddedSize <= offset) break;
    offset = payload + paddedSize;
  }
  return null;
}

const ISO_IMAGE_BRANDS = new Set([
  "avif", "avis", "heic", "heix", "hevc", "hevx", "mif1", "msf1",
]);
const MAX_BMFF_BOXES = 4_096;

function boxHeader(bytes, offset, parentEnd) {
  if (offset + 8 > parentEnd) return null;
  const size32 = uint32be(bytes, offset);
  const type = ascii(bytes, offset + 4, 4);
  let headerSize = 8;
  let size = size32;
  if (size32 === 1) {
    if (offset + 16 > parentEnd) return null;
    const high = uint32be(bytes, offset + 8);
    const low = uint32be(bytes, offset + 12);
    if (high > 0x1fffff) return null;
    size = high * 0x100000000 + low;
    headerSize = 16;
  } else if (size32 === 0) {
    size = parentEnd - offset;
  }
  if (!Number.isSafeInteger(size) || size < headerSize || offset + size > parentEnd) return null;
  return {
    type,
    start: offset,
    contentStart: offset + headerSize,
    end: offset + size,
  };
}

function boxChildren(bytes, start, end, budget) {
  const boxes = [];
  let offset = start;
  while (offset < end) {
    if (end - offset < 8) {
      for (let index = offset; index < end; index += 1) if (bytes[index] !== 0) return null;
      break;
    }
    const box = boxHeader(bytes, offset, end);
    if (!box || box.end <= offset) return null;
    budget.remaining -= 1;
    if (budget.remaining < 0) return null;
    boxes.push(box);
    offset = box.end;
  }
  return boxes;
}

export function isIsoBmffImage(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  const ftyp = boxHeader(bytes, 0, bytes.length);
  if (!ftyp || ftyp.type !== "ftyp" || ftyp.end > bytes.length || ftyp.end - ftyp.contentStart < 8) {
    return false;
  }
  const brands = [ascii(bytes, ftyp.contentStart, 4)];
  for (let offset = ftyp.contentStart + 8; offset + 4 <= ftyp.end; offset += 4) {
    brands.push(ascii(bytes, offset, 4));
  }
  return brands.some((brand) => ISO_IMAGE_BRANDS.has(brand));
}

function sniffIsoBmff(bytes) {
  if (!isIsoBmffImage(bytes)) return null;
  const budget = { remaining: MAX_BMFF_BOXES };
  const topLevel = boxChildren(bytes, 0, bytes.length, budget);
  if (!topLevel) return null;

  const candidates = [];
  for (const meta of topLevel.filter((box) => box.type === "meta")) {
    if (meta.contentStart + 4 > meta.end) return null;
    const metaChildren = boxChildren(bytes, meta.contentStart + 4, meta.end, budget);
    if (!metaChildren) return null;
    for (const iprp of metaChildren.filter((box) => box.type === "iprp")) {
      const propertyChildren = boxChildren(bytes, iprp.contentStart, iprp.end, budget);
      if (!propertyChildren) return null;
      for (const ipco of propertyChildren.filter((box) => box.type === "ipco")) {
        const properties = boxChildren(bytes, ipco.contentStart, ipco.end, budget);
        if (!properties) return null;
        for (const ispe of properties.filter((box) => box.type === "ispe")) {
          if (ispe.end - ispe.contentStart < 12) return null;
          const candidate = dimensions(
            uint32be(bytes, ispe.contentStart + 4),
            uint32be(bytes, ispe.contentStart + 8),
            "iso-bmff",
          );
          if (candidate) candidates.push(candidate);
        }
      }
    }
  }
  return candidates.sort((a, b) => b.width * b.height - a.width * a.height)[0] || null;
}

export function sniffImageDimensions(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);

  if (
    bytes.length >= 24 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === "PNG" &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a &&
    ascii(bytes, 12, 4) === "IHDR"
  ) {
    return dimensions(uint32be(bytes, 16), uint32be(bytes, 20), "png");
  }

  if (bytes.length >= 10 && ["GIF87a", "GIF89a"].includes(ascii(bytes, 0, 6))) {
    return dimensions(uint16le(bytes, 6), uint16le(bytes, 8), "gif");
  }

  if (bytes.length >= 26 && ascii(bytes, 0, 2) === "BM") {
    const dibSize = uint32le(bytes, 14);
    if (dibSize === 12) return dimensions(uint16le(bytes, 18), uint16le(bytes, 20), "bmp");
    const rawWidth = uint32le(bytes, 18);
    const rawHeight = uint32le(bytes, 22);
    const width = rawWidth > 0x7fffffff ? 0x100000000 - rawWidth : rawWidth;
    const height = rawHeight > 0x7fffffff ? 0x100000000 - rawHeight : rawHeight;
    return dimensions(Math.abs(width), Math.abs(height), "bmp");
  }

  return sniffJpeg(bytes) || sniffWebp(bytes) || sniffIsoBmff(bytes);
}
