import assert from "node:assert/strict";
import test from "node:test";
import { JPEG_MAX_DATA_URL_CHARS, pdfLogoFromDataUrl, pngPixelCount } from "./pdfLogo.ts";

function pngHeader(width: number, height: number): string {
  const bytes = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const n of [width, height]) bytes.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  bytes.push(8, 6, 0, 0, 0);
  return btoa(String.fromCharCode(...bytes));
}

test("png pixel count comes from the IHDR chunk", () => {
  assert.equal(pngPixelCount(pngHeader(512, 256)), 512 * 256);
  assert.equal(pngPixelCount(pngHeader(4032, 3024)), 4032 * 3024);
  assert.equal(pngPixelCount(btoa("not a png at all, just text")), null);
});

test("small png logos are drawn, huge ones fall back", () => {
  assert.equal(pdfLogoFromDataUrl(`data:image/png;base64,${pngHeader(512, 512)}`)?.format, "PNG");
  assert.equal(pdfLogoFromDataUrl(`data:image/png;base64,${pngHeader(4032, 3024)}`), null);
});

test("jpeg logos are capped by size", () => {
  assert.equal(pdfLogoFromDataUrl("data:image/jpeg;base64,/9j/4AAQ")?.format, "JPEG");
  assert.equal(pdfLogoFromDataUrl("data:image/jpg;base64,/9j/4AAQ")?.format, "JPEG");
  const huge = `data:image/jpeg;base64,${"A".repeat(JPEG_MAX_DATA_URL_CHARS)}`;
  assert.equal(pdfLogoFromDataUrl(huge), null);
});

test("formats jsPDF cannot draw are skipped", () => {
  assert.equal(pdfLogoFromDataUrl("data:image/webp;base64,UklGR"), null);
  assert.equal(pdfLogoFromDataUrl("data:image/svg+xml;utf8,<svg/>"), null);
});
