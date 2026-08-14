import { deflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const extensionRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(extensionRoot, "..");
const manifest = JSON.parse(readFileSync(join(extensionRoot, "manifest.json"), "utf8"));
const outputDir = join(repositoryRoot, "release");
const outputPath = join(outputDir, `originlens-v${manifest.version}.zip`);

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  CRC_TABLE[n] = value >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(absolute));
    else if (entry.isFile()) files.push(absolute);
  }
  return files;
}

function archiveName(absolute, root = extensionRoot) {
  return relative(root, absolute).split(sep).join("/");
}

const extensionFiles = [
  "manifest.json",
  "model_manifest.json",
  "runtime-lock.json",
  ...walk(join(extensionRoot, "src")).map((file) => archiveName(file)),
  ...walk(join(extensionRoot, "icons")).map((file) => archiveName(file)),
  ...walk(join(extensionRoot, "fonts")).map((file) => archiveName(file)),
  ...walk(join(extensionRoot, "vendor", "ort")).map((file) => archiveName(file)),
].map((name) => ({
  name,
  absolute: join(extensionRoot, name),
}));

const documentationFiles = [
  "LICENSE",
  "README.md",
  "BENCHMARK.md",
  "COMPLIANCE.md",
  "MODEL_CARD.md",
  "PRIVACY.md",
  "THIRD_PARTY_NOTICES.md",
  "SECURITY.md",
  "docs/screenshots/setup-ready.png",
].map((name) => ({
  name,
  absolute: join(repositoryRoot, name),
}));

const entries = [...extensionFiles, ...documentationFiles]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map(({ name, absolute }) => {
    if (!statSync(absolute).isFile()) throw new Error(`not a regular file: ${absolute}`);
    const source = readFileSync(absolute);
    const compressed = deflateRawSync(source, { level: 9 });
    return {
      name,
      nameBuffer: Buffer.from(name, "utf8"),
      source,
      compressed,
      crc: crc32(source),
      offset: 0,
    };
  });

const localParts = [];
let offset = 0;
for (const entry of entries) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0x0800, 6);
  header.writeUInt16LE(8, 8);
  header.writeUInt16LE(0, 10);
  header.writeUInt16LE(33, 12);
  header.writeUInt32LE(entry.crc, 14);
  header.writeUInt32LE(entry.compressed.length, 18);
  header.writeUInt32LE(entry.source.length, 22);
  header.writeUInt16LE(entry.nameBuffer.length, 26);
  header.writeUInt16LE(0, 28);
  entry.offset = offset;
  localParts.push(header, entry.nameBuffer, entry.compressed);
  offset += header.length + entry.nameBuffer.length + entry.compressed.length;
}

const centralParts = [];
let centralSize = 0;
for (const entry of entries) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(0x02014b50, 0);
  header.writeUInt16LE(0x0314, 4);
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(0x0800, 8);
  header.writeUInt16LE(8, 10);
  header.writeUInt16LE(0, 12);
  header.writeUInt16LE(33, 14);
  header.writeUInt32LE(entry.crc, 16);
  header.writeUInt32LE(entry.compressed.length, 20);
  header.writeUInt32LE(entry.source.length, 24);
  header.writeUInt16LE(entry.nameBuffer.length, 28);
  header.writeUInt16LE(0, 30);
  header.writeUInt16LE(0, 32);
  header.writeUInt16LE(0, 34);
  header.writeUInt16LE(0, 36);
  header.writeUInt32LE((0o100644 << 16) >>> 0, 38);
  header.writeUInt32LE(entry.offset, 42);
  centralParts.push(header, entry.nameBuffer);
  centralSize += header.length + entry.nameBuffer.length;
}

const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(0, 4);
end.writeUInt16LE(0, 6);
end.writeUInt16LE(entries.length, 8);
end.writeUInt16LE(entries.length, 10);
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(offset, 16);
end.writeUInt16LE(0, 20);

mkdirSync(outputDir, { recursive: true });
writeFileSync(outputPath, Buffer.concat([...localParts, ...centralParts, end]));
const digest = createHash("sha256").update(readFileSync(outputPath)).digest("hex");
writeFileSync(join(outputDir, "SHA256SUMS"), `${digest}  ${basename(outputPath)}\n`);
console.log(
  `created ${basename(outputPath)} (${entries.length} files, ${statSync(outputPath).size} bytes, sha256 ${digest})`,
);
