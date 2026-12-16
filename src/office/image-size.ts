export interface ImageInfo {
  mime: "image/png" | "image/jpeg" | "image/gif";
  extension: "png" | "jpeg" | "gif";
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Read dimensions from a PNG, JPEG or GIF header without decoding pixels. */
export function imageInfo(data: Buffer): ImageInfo {
  if (data.length >= 24 && data.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    return check({ mime: "image/png", extension: "png", width, height });
  }
  if (data.length >= 10 && data.subarray(0, 3).toString("latin1") === "GIF") {
    return check({
      mime: "image/gif",
      extension: "gif",
      width: data.readUInt16LE(6),
      height: data.readUInt16LE(8),
    });
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = data[offset + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = data.readUInt16BE(offset + 2);
      if (length < 2) break;
      const isSof =
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        return check({
          mime: "image/jpeg",
          extension: "jpeg",
          height: data.readUInt16BE(offset + 5),
          width: data.readUInt16BE(offset + 7),
        });
      }
      offset += 2 + length;
    }
    throw new Error("could not read JPEG dimensions");
  }
  throw new Error("unsupported image format (expected PNG, JPEG or GIF)");
}

function check(info: ImageInfo): ImageInfo {
  if (info.width <= 0 || info.height <= 0) throw new Error("image has invalid dimensions");
  return info;
}
