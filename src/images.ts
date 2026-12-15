import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import type { ImageInput } from "./providers/types.js";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES = 4;

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** Read local image files into data-URL inputs for the model. */
export async function loadImageInputs(paths: string[]): Promise<ImageInput[]> {
  if (paths.length > MAX_IMAGES) {
    throw new Error(`at most ${MAX_IMAGES} images are supported, got ${paths.length}`);
  }
  const images: ImageInput[] = [];
  for (const path of paths) {
    const mime = MIME_BY_EXTENSION[extname(path).toLowerCase()];
    if (!mime) {
      throw new Error(
        `unsupported image type: ${path} (expected ${Object.keys(MIME_BY_EXTENSION).join(", ")})`,
      );
    }
    const info = await stat(path).catch(() => null);
    if (info === null || !info.isFile()) throw new Error(`image not found: ${path}`);
    if (info.size === 0) throw new Error(`image is empty: ${path}`);
    if (info.size > MAX_IMAGE_BYTES) {
      throw new Error(
        `image is too large: ${path} (${info.size} bytes; max ${MAX_IMAGE_BYTES})`,
      );
    }
    const data = await readFile(path);
    images.push({ url: `data:${mime};base64,${data.toString("base64")}` });
  }
  return images;
}
