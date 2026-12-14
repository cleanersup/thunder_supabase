/**
 * Company logo for the PDF functions, or null when drawing it would not fit the
 * edge worker's CPU limit (soft 1 s, hard 2 s, fixed by the Supabase CLI).
 *
 * jsPDF copies JPEG bytes into the file without decoding them, so their cost
 * grows with file size. PNG is decoded pixel by pixel and recompressed, so its
 * cost grows with width × height, which a small file size does not bound.
 *
 * The apps resize logos to 512 px on upload; these caps only catch logos saved
 * before that change.
 */

export type PdfLogo = { data: string; format: "PNG" | "JPEG" };

export const PNG_MAX_PIXELS = 1024 * 1024;
export const JPEG_MAX_DATA_URL_CHARS = 3_000_000;
const MAX_FETCH_BYTES = 2_500_000;

/** Width × height from the PNG IHDR chunk, which always starts the file. */
export function pngPixelCount(base64: string): number | null {
  let head: string;
  try {
    // 24 bytes: signature (8), chunk length (4), "IHDR" (4), width (4), height (4).
    head = atob(base64.slice(0, 32));
  } catch {
    return null;
  }
  if (head.length < 24 || head.slice(1, 4) !== "PNG" || head.slice(12, 16) !== "IHDR") return null;
  const u32 = (o: number) =>
    head.charCodeAt(o) * 0x1000000 + (head.charCodeAt(o + 1) << 16) + (head.charCodeAt(o + 2) << 8) +
    head.charCodeAt(o + 3);
  return u32(16) * u32(20);
}

export function pdfLogoFromDataUrl(src: string): PdfLogo | null {
  const match = /^data:image\/(png|jpe?g);base64,/i.exec(src);
  if (!match) return null;

  if (match[1].toLowerCase() === "png") {
    const pixels = pngPixelCount(src.slice(match[0].length));
    if (pixels === null) return null;
    if (pixels > PNG_MAX_PIXELS) {
      console.warn(`[pdfLogo] PNG logo has ${pixels} pixels (max ${PNG_MAX_PIXELS}); drawing initials`);
      return null;
    }
    return { data: src, format: "PNG" };
  }

  if (src.length > JPEG_MAX_DATA_URL_CHARS) {
    console.warn(`[pdfLogo] JPEG logo is ${src.length} chars (max ${JPEG_MAX_DATA_URL_CHARS}); drawing initials`);
    return null;
  }
  return { data: src, format: "JPEG" };
}

export async function loadLogoForPdf(src: string | null | undefined): Promise<PdfLogo | null> {
  if (!src || typeof src !== "string") return null;
  const trimmed = src.trim();
  if (trimmed.startsWith("data:")) return pdfLogoFromDataUrl(trimmed);
  if (!trimmed.startsWith("http")) return null;

  try {
    const res = await fetch(trimmed);
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") || "").toLowerCase();
    const mime = type.includes("png") ? "image/png" : type.includes("jpeg") || type.includes("jpg") ? "image/jpeg" : null;
    if (!mime) return null;
    if (Number(res.headers.get("content-length") || 0) > MAX_FETCH_BYTES) return null;

    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_FETCH_BYTES) return null;
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return pdfLogoFromDataUrl(`data:${mime};base64,${btoa(binary)}`);
  } catch {
    return null;
  }
}
