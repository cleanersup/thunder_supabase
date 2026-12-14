import assert from "node:assert/strict";
import test from "node:test";
import { renderPdfDownloadPage, wantsDownloadPage } from "./pdfDownloadPage.ts";

const pdfUrl = "https://portal.thunderpro.co/functions/v1/download-estimate-pdf?token=abc";
const req = (headers: Record<string, string>, method = "GET") => new Request(pdfUrl, { method, headers });

test("browser navigations get the page", () => {
  assert.equal(wantsDownloadPage(req({ "sec-fetch-dest": "document" }), new URL(pdfUrl)), true);
  assert.equal(wantsDownloadPage(req({ accept: "text/html,application/xhtml+xml,*/*;q=0.8" }), new URL(pdfUrl)), true);
});

test("fetch callers and the download request get the PDF", () => {
  assert.equal(wantsDownloadPage(req({ "sec-fetch-dest": "empty", accept: "*/*" }), new URL(pdfUrl)), false);
  assert.equal(wantsDownloadPage(req({ accept: "*/*" }), new URL(pdfUrl)), false);
  assert.equal(wantsDownloadPage(req({ "sec-fetch-dest": "iframe" }), new URL(pdfUrl)), false);
  assert.equal(wantsDownloadPage(req({ "sec-fetch-dest": "document" }), new URL(`${pdfUrl}&download=1`)), false);
  assert.equal(wantsDownloadPage(req({ "sec-fetch-dest": "document" }, "HEAD"), new URL(pdfUrl)), false);
});

test("page links to the same query plus download=1, escaped", () => {
  const html = renderPdfDownloadPage(new URL(`${pdfUrl}&x="><script>`));
  assert.match(html, /href="\?token=abc&amp;x=%22%3E%3Cscript%3E&amp;download=1"/);
  assert.doesNotMatch(html, /"><script>/);
});
