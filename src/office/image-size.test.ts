import assert from "node:assert/strict";
import { test } from "node:test";
import { imageInfo } from "./image-size.js";

const PNG_1x1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PzWvWQAAAABJRU5ErkJggg==",
  "base64",
);

test("reads PNG dimensions", () => {
  assert.deepEqual(imageInfo(PNG_1x1), {
    mime: "image/png",
    extension: "png",
    width: 1,
    height: 1,
  });
});

test("reads GIF dimensions", () => {
  const gif = Buffer.concat([
    Buffer.from("GIF89a", "latin1"),
    Buffer.from([0x40, 0x00, 0x20, 0x00, 0x00, 0x00, 0x00]),
  ]);
  assert.deepEqual(imageInfo(gif), {
    mime: "image/gif",
    extension: "gif",
    width: 64,
    height: 32,
  });
});

test("rejects unknown formats", () => {
  assert.throws(() => imageInfo(Buffer.from("not an image")), /unsupported image format/);
});
