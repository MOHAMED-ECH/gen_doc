import { deflateRawSync, inflateRawSync } from "node:zlib";

const LOCAL_FILE_HEADER = 0x04034b50;
const CENTRAL_DIRECTORY_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const UTF8_FLAG = 0x0800;
const DEFLATE_METHOD = 8;
const MAX_EOCD_SEARCH = 65_557;

const CRC_TABLE = buildCrcTable();

export function createDeterministicZip(entries, options = {}) {
  const normalized = normalizeEntries(entries);
  const { date, time } = toDosDateTime(options.timestamp ?? new Date(0));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of normalized) {
    const name = Buffer.from(entry.path, "utf8");
    const compressed = deflateRawSync(entry.data, { level: 9 });
    const checksum = crc32(entry.data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(DEFLATE_METHOD, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(date, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const localRecord = Buffer.concat([localHeader, name, compressed]);
    localParts.push(localRecord);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_DIRECTORY_HEADER, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(DEFLATE_METHOD, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(date, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(Buffer.concat([centralHeader, name]));
    offset += localRecord.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(normalized.length, 8);
  end.writeUInt16LE(normalized.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, end]);
}

export function readZipEntries(archive, options = {}) {
  const buffer = Buffer.isBuffer(archive) ? archive : Buffer.from(archive);
  const maxEntries = options.maxEntries ?? 256;
  const maxUncompressedBytes = options.maxUncompressedBytes ?? 64 * 1024 * 1024;
  const eocdOffset = findEndOfCentralDirectory(buffer);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (entryCount > maxEntries) throw invalidZip("ZIP entry limit exceeded.");
  if (centralOffset + centralSize > eocdOffset) throw invalidZip("Invalid central directory bounds.");

  const entries = [];
  const paths = new Set();
  let cursor = centralOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < entryCount; index += 1) {
    ensureBounds(buffer, cursor, 46);
    if (buffer.readUInt32LE(cursor) !== CENTRAL_DIRECTORY_HEADER) throw invalidZip("Invalid central directory entry.");
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const expectedCrc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    ensureBounds(buffer, cursor + 46, nameLength + extraLength + commentLength);
    const path = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    assertSafePath(path);
    if (paths.has(path)) throw invalidZip(`Duplicate ZIP entry: ${path}`);
    if (flags & 0x0001) throw invalidZip("Encrypted ZIP entries are not supported.");
    if (method !== 0 && method !== DEFLATE_METHOD) throw invalidZip(`Unsupported ZIP compression method: ${method}`);

    ensureBounds(buffer, localOffset, 30);
    if (buffer.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER) throw invalidZip("Invalid local file header.");
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    ensureBounds(buffer, dataOffset, compressedSize);
    const compressed = buffer.subarray(dataOffset, dataOffset + compressedSize);
    const data = method === DEFLATE_METHOD ? inflateRawSync(compressed) : Buffer.from(compressed);
    if (data.length !== uncompressedSize) throw invalidZip(`Size mismatch for ${path}.`);
    if (crc32(data) !== expectedCrc) throw invalidZip(`CRC mismatch for ${path}.`);

    totalUncompressed += data.length;
    if (totalUncompressed > maxUncompressedBytes) throw invalidZip("ZIP uncompressed size limit exceeded.");
    paths.add(path);
    entries.push({ path, data });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  if (cursor !== centralOffset + centralSize) throw invalidZip("Central directory size mismatch.");
  return entries;
}

function normalizeEntries(entries) {
  if (!Array.isArray(entries) || !entries.length) throw new TypeError("ZIP entries are required.");
  const paths = new Set();
  return entries.map((entry) => {
    const path = String(entry.path ?? "").replaceAll("\\", "/");
    assertSafePath(path);
    if (paths.has(path)) throw new TypeError(`Duplicate ZIP entry: ${path}`);
    paths.add(path);
    return { path, data: Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? "") };
  }).sort((left, right) => left.path.localeCompare(right.path, "en"));
}

function assertSafePath(path) {
  if (!path || path.startsWith("/") || /^[a-z]:/i.test(path)) throw invalidZip(`Unsafe ZIP path: ${path}`);
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw invalidZip(`Unsafe ZIP path: ${path}`);
}

function toDosDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("Invalid ZIP timestamp.");
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  const dosTime = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2);
  return { date: dosDate, time: dosTime };
}

function findEndOfCentralDirectory(buffer) {
  const start = Math.max(0, buffer.length - MAX_EOCD_SEARCH);
  for (let offset = buffer.length - 22; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === END_OF_CENTRAL_DIRECTORY) return offset;
  }
  throw invalidZip("ZIP end record not found.");
}

function ensureBounds(buffer, offset, length) {
  if (offset < 0 || length < 0 || offset + length > buffer.length) throw invalidZip("ZIP record exceeds archive bounds.");
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildCrcTable() {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
}

function invalidZip(message) {
  const error = new Error(message);
  error.code = "invalid_zip";
  return error;
}
