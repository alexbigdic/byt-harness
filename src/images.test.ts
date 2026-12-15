import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadImageInputs } from "./images.js";

test("loads supported images as data URLs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "byt-images-"));
  try {
    const png = join(dir, "a.png");
    await writeFile(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const images = await loadImageInputs([png]);
    assert.equal(images.length, 1);
    assert.match(images[0]!.url, /^data:image\/png;base64,/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejects unsupported, missing, and too many images", async () => {
  const dir = await mkdtemp(join(tmpdir(), "byt-images-"));
  try {
    const bmp = join(dir, "a.bmp");
    await writeFile(bmp, Buffer.from([1, 2, 3]));
    await assert.rejects(() => loadImageInputs([bmp]), /unsupported image type/);
    await assert.rejects(() => loadImageInputs([join(dir, "missing.png")]), /image not found/);
    await assert.rejects(
      () => loadImageInputs(Array.from({ length: 5 }, (_, i) => join(dir, `${i}.png`))),
      /at most 4 images/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
