#!/usr/bin/env node
/**
 * One-time fix for company logos saved before the apps resized them on upload.
 *
 * Re-saves every `profiles.company_logo` that is wider or taller than 512 px, or in
 * a format the PDF functions cannot draw (WebP, GIF, SVG...), as a 512 px PNG
 * (when it has transparency) or JPEG. Same rule as `shrinkLogoDataUrl` in the apps.
 * A logo that already fits is left untouched, so running it twice is safe.
 *
 * Runs with Node 18+ and `sharp`, outside the edge runtime:
 *
 *   mkdir -p /tmp/logo-fix && cp scripts/shrink-company-logos.mjs /tmp/logo-fix/
 *   cd /tmp/logo-fix && npm i sharp
 *   export SUPABASE_URL=https://portal.thunderpro.co
 *   export SUPABASE_SERVICE_ROLE_KEY=...    # SERVICE_ROLE_KEY from `supabase status -o env`, or the sb_secret_ key
 *   node shrink-company-logos.mjs           # dry run: lists what would change
 *   node shrink-company-logos.mjs --apply   # writes the smaller logos
 */
import sharp from "sharp";

const MAX_DIMENSION = 512;
const PAGE_SIZE = 20;

const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const apply = process.argv.includes("--apply");

if (!url || !key) {
  console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}

// `sb_secret_` keys are not JWTs: the gateway swaps them for one, and sending one as Bearer is rejected.
const headers = key.startsWith("sb_")
  ? { apikey: key, "Content-Type": "application/json" }
  : { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

async function fetchPage(offset) {
  const query = `select=user_id,company_name,company_logo&company_logo=not.is.null&order=user_id&limit=${PAGE_SIZE}&offset=${offset}`;
  const res = await fetch(`${url}/rest/v1/profiles?${query}`, { headers });
  if (!res.ok) throw new Error(`Read failed (${res.status}): ${await res.text()}`);
  return res.json();
}

async function readLogoBytes(logo) {
  const dataUrl = /^data:[^;,]*(;base64)?,/i.exec(logo);
  if (dataUrl) {
    const body = logo.slice(dataUrl[0].length);
    return dataUrl[1] ? Buffer.from(body, "base64") : Buffer.from(decodeURIComponent(body));
  }
  if (/^https?:\/\//i.test(logo)) {
    const res = await fetch(logo);
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
  return null;
}

async function shrink(bytes) {
  const meta = await sharp(bytes, { failOn: "none" }).metadata();
  const longest = Math.max(meta.width ?? 0, meta.height ?? 0);
  const pdfFormat = meta.format === "png" || meta.format === "jpeg";
  if (!longest || (longest <= MAX_DIMENSION && pdfFormat)) return null;

  const resized = await sharp(bytes, { failOn: "none" })
    .rotate()
    .resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: "inside", withoutEnlargement: true })
    .toBuffer();
  const { isOpaque } = await sharp(resized).stats();
  const out = isOpaque
    ? await sharp(resized).flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer()
    : await sharp(resized).png({ compressionLevel: 9 }).toBuffer();
  const outMeta = await sharp(out).metadata();
  return {
    dataUrl: `data:image/${isOpaque ? "jpeg" : "png"};base64,${out.toString("base64")}`,
    from: `${meta.format} ${meta.width}x${meta.height}`,
    to: `${isOpaque ? "jpeg" : "png"} ${outMeta.width}x${outMeta.height}`,
  };
}

async function save(userId, dataUrl) {
  const res = await fetch(`${url}/rest/v1/profiles?user_id=eq.${encodeURIComponent(userId)}`, {
    method: "PATCH",
    headers: { ...headers, Prefer: "return=minimal" },
    body: JSON.stringify({ company_logo: dataUrl }),
  });
  if (!res.ok) throw new Error(`Save failed (${res.status}): ${await res.text()}`);
}

const kb = (chars) => `${Math.round(chars / 1024)} KB`;
let scanned = 0;
let changed = 0;
let failed = 0;

console.log(apply ? "Applying changes." : "Dry run. Add --apply to save.");

for (let offset = 0; ; offset += PAGE_SIZE) {
  const rows = await fetchPage(offset);
  if (rows.length === 0) break;

  for (const row of rows) {
    scanned++;
    const label = `${row.user_id} (${row.company_name || "no company name"})`;
    try {
      const bytes = await readLogoBytes(row.company_logo.trim());
      if (!bytes) continue;
      const result = await shrink(bytes);
      if (!result) continue;

      changed++;
      console.log(`${label}: ${result.from}, ${kb(row.company_logo.length)} -> ${result.to}, ${kb(result.dataUrl.length)}`);
      if (apply) await save(row.user_id, result.dataUrl);
    } catch (err) {
      failed++;
      console.error(`${label}: skipped, ${err instanceof Error ? err.message : err}`);
    }
  }
}

console.log(`\nScanned ${scanned} logos. ${apply ? "Shrunk" : "Would shrink"} ${changed}. Failed ${failed}.`);
