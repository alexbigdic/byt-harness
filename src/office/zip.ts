import { inflateRawSync } from "node:zlib";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_ENTRY_UNCOMPRESSED = 32 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED = 64 * 1024 * 1024;

export class OfficeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OfficeError";
  }
}

/**
 * Minimal ZIP reader for Office Open XML containers. It intentionally supports
 * only the stored and deflate methods used by .docx/.xlsx files and ignores
 * metadata that is irrelevant for text extraction.
 */
export function readZipEntries(data: Buffer): Map<string, Buffer> {
  if (data.length < 22) throw new OfficeError("File is too small to be a ZIP container");
  const eocd = findEndOfCentralDirectory(data);
  if (eocd === -1) throw new OfficeError("ZIP end-of-central-directory record not found");

  const count = data.readUInt16LE(eocd + 10);
  const centralSize = data.readUInt32LE(eocd + 12);
  const centralOffset = data.readUInt32LE(eocd + 16);
  if (centralOffset + centralSize > data.length) {
    throw new OfficeError("ZIP central directory is outside the file");
  }

  const entries = new Map<string, Buffer>();
  let total = 0;
  let offset = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > data.length || data.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new OfficeError("Invalid ZIP central directory entry");
    }
    const flags = data.readUInt16LE(offset + 8);
    const method = data.readUInt16LE(offset + 10);
    const compressedSize = data.readUInt32LE(offset + 20);
    const uncompressedSize = data.readUInt32LE(offset + 24);
    const nameLength = data.readUInt16LE(offset + 28);
    const extraLength = data.readUInt16LE(offset + 30);
    const commentLength = data.readUInt16LE(offset + 32);
    const localOffset = data.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > data.length) throw new OfficeError("Invalid ZIP entry name");
    const name = data.subarray(nameStart, nameEnd).toString(flags & 0x800 ? "utf8" : "latin1");
    offset = nameEnd + extraLength + commentLength;

    if (name.endsWith("/")) continue;
    if (
      uncompressedSize > MAX_ENTRY_UNCOMPRESSED ||
      total + uncompressedSize > MAX_TOTAL_UNCOMPRESSED
    ) {
      throw new OfficeError("Office document expands beyond the allowed limit");
    }

    if (localOffset + 30 > data.length || data.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
      throw new OfficeError(`Invalid ZIP local header for ${name}`);
    }
    const localNameLength = data.readUInt16LE(localOffset + 26);
    const localExtraLength = data.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > data.length) throw new OfficeError(`ZIP entry ${name} is truncated`);

    const compressed = data.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (method === 0) {
      content = Buffer.from(compressed);
    } else if (method === 8) {
      content = inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_UNCOMPRESSED });
    } else {
      throw new OfficeError(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    if (content.length > uncompressedSize) {
      throw new OfficeError(`ZIP entry ${name} expands beyond its declared size`);
    }
    total += content.length;
    if (total > MAX_TOTAL_UNCOMPRESSED) {
      throw new OfficeError("Office document expands beyond the 64 MiB limit");
    }
    entries.set(name, content);
  }
  return entries;
}

function findEndOfCentralDirectory(data: Buffer): number {
  const start = Math.max(0, data.length - 22 - 0xffff);
  for (let offset = data.length - 22; offset >= start; offset -= 1) {
    if (data.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}
