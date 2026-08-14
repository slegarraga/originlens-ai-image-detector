import assert from "node:assert/strict";
import { test } from "node:test";

import { isIsoBmffImage, sniffImageDimensions } from "../src/image-headers.js";

const writeAscii = (bytes, offset, value) => {
  for (let index = 0; index < value.length; index += 1) bytes[offset + index] = value.charCodeAt(index);
};

test("reads bounded PNG, GIF, BMP, and JPEG headers", () => {
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  writeAscii(png, 12, "IHDR");
  new DataView(png.buffer).setUint32(16, 1920);
  new DataView(png.buffer).setUint32(20, 1080);
  assert.deepEqual(sniffImageDimensions(png), { width: 1920, height: 1080, format: "png" });

  const gif = new Uint8Array(10);
  writeAscii(gif, 0, "GIF89a");
  new DataView(gif.buffer).setUint16(6, 640, true);
  new DataView(gif.buffer).setUint16(8, 480, true);
  assert.deepEqual(sniffImageDimensions(gif), { width: 640, height: 480, format: "gif" });

  const bmp = new Uint8Array(26);
  writeAscii(bmp, 0, "BM");
  new DataView(bmp.buffer).setUint32(14, 40, true);
  new DataView(bmp.buffer).setInt32(18, 1200, true);
  new DataView(bmp.buffer).setInt32(22, -800, true);
  assert.deepEqual(sniffImageDimensions(bmp), { width: 1200, height: 800, format: "bmp" });

  const jpeg = new Uint8Array(21);
  jpeg.set([0xff, 0xd8, 0xff, 0xc2, 0x00, 0x11, 0x08, 0x04, 0x38, 0x07, 0x80]);
  assert.deepEqual(sniffImageDimensions(jpeg), { width: 1920, height: 1080, format: "jpeg" });
});

test("reads WebP lossy, lossless, and extended canvases", () => {
  const extended = new Uint8Array(30);
  writeAscii(extended, 0, "RIFF");
  writeAscii(extended, 8, "WEBP");
  writeAscii(extended, 12, "VP8X");
  new DataView(extended.buffer).setUint32(16, 10, true);
  extended.set([0xff, 0x07, 0x00], 24);
  extended.set([0x37, 0x04, 0x00], 27);
  assert.deepEqual(sniffImageDimensions(extended), { width: 2048, height: 1080, format: "webp" });

  const lossy = new Uint8Array(30);
  writeAscii(lossy, 0, "RIFF");
  writeAscii(lossy, 8, "WEBP");
  writeAscii(lossy, 12, "VP8 ");
  new DataView(lossy.buffer).setUint32(16, 10, true);
  lossy.set([0x9d, 0x01, 0x2a], 23);
  new DataView(lossy.buffer).setUint16(26, 800, true);
  new DataView(lossy.buffer).setUint16(28, 600, true);
  assert.deepEqual(sniffImageDimensions(lossy), { width: 800, height: 600, format: "webp" });

  const lossless = new Uint8Array(26);
  writeAscii(lossless, 0, "RIFF");
  writeAscii(lossless, 8, "WEBP");
  writeAscii(lossless, 12, "VP8L");
  new DataView(lossless.buffer).setUint32(16, 5, true);
  lossless.set([0x2f, 0xff, 0xc0, 0xff, 0x03], 20);
  assert.deepEqual(sniffImageDimensions(lossless), { width: 256, height: 4096, format: "webp" });
});

test("validates the ISO-BMFF box path and uses the largest ispe canvas", () => {
  const avif = new Uint8Array(92);
  const view = new DataView(avif.buffer);
  view.setUint32(0, 24);
  writeAscii(avif, 4, "ftyp");
  writeAscii(avif, 8, "avif");
  writeAscii(avif, 16, "avif");
  writeAscii(avif, 20, "mif1");
  view.setUint32(24, 68);
  writeAscii(avif, 28, "meta");
  view.setUint32(36, 56);
  writeAscii(avif, 40, "iprp");
  view.setUint32(44, 48);
  writeAscii(avif, 48, "ipco");
  view.setUint32(52, 20);
  writeAscii(avif, 56, "ispe");
  view.setUint32(64, 800);
  view.setUint32(68, 600);
  view.setUint32(72, 20);
  writeAscii(avif, 76, "ispe");
  view.setUint32(84, 3840);
  view.setUint32(88, 2160);
  assert.equal(isIsoBmffImage(avif), true);
  assert.deepEqual(sniffImageDimensions(avif), { width: 3840, height: 2160, format: "iso-bmff" });
});

test("rejects fake or truncated BMFF properties and unverified ICO directories", () => {
  const fake = new Uint8Array(52);
  const fakeView = new DataView(fake.buffer);
  fakeView.setUint32(0, 24);
  writeAscii(fake, 4, "ftyp");
  writeAscii(fake, 8, "avif");
  writeAscii(fake, 16, "avif");
  fakeView.setUint32(24, 28);
  writeAscii(fake, 28, "free");
  writeAscii(fake, 32, "ispe");
  fakeView.setUint32(40, 640);
  fakeView.setUint32(44, 480);
  assert.equal(sniffImageDimensions(fake), null);

  const truncated = new Uint8Array(60);
  truncated.set(fake.subarray(0, 24));
  new DataView(truncated.buffer).setUint32(24, 80);
  writeAscii(truncated, 28, "meta");
  assert.equal(sniffImageDimensions(truncated), null);

  const ico = new Uint8Array(22);
  ico.set([0, 0, 1, 0, 1, 0, 32, 32]);
  assert.equal(sniffImageDimensions(ico), null);
});

test("caps adversarial BMFF box counts before materializing unbounded state", () => {
  const freeBoxes = 4_097;
  const bytes = new Uint8Array(24 + freeBoxes * 8 + 48);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 24);
  writeAscii(bytes, 4, "ftyp");
  writeAscii(bytes, 8, "avif");
  writeAscii(bytes, 16, "avif");
  for (let index = 0; index < freeBoxes; index += 1) {
    const offset = 24 + index * 8;
    view.setUint32(offset, 8);
    writeAscii(bytes, offset + 4, "free");
  }
  const meta = 24 + freeBoxes * 8;
  view.setUint32(meta, 48);
  writeAscii(bytes, meta + 4, "meta");
  view.setUint32(meta + 12, 36);
  writeAscii(bytes, meta + 16, "iprp");
  view.setUint32(meta + 20, 28);
  writeAscii(bytes, meta + 24, "ipco");
  view.setUint32(meta + 28, 20);
  writeAscii(bytes, meta + 32, "ispe");
  view.setUint32(meta + 40, 640);
  view.setUint32(meta + 44, 480);
  assert.equal(sniffImageDimensions(bytes), null);
});

test("rejects unknown, truncated, and zero-sized headers", () => {
  assert.equal(sniffImageDimensions(new Uint8Array()), null);
  assert.equal(sniffImageDimensions(new Uint8Array([0xff, 0xd8, 0xff])), null);

  const zeroPng = new Uint8Array(24);
  zeroPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  writeAscii(zeroPng, 12, "IHDR");
  assert.equal(sniffImageDimensions(zeroPng), null);
});
