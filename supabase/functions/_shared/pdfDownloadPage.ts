/**
 * Instant page for PDF links opened from email and SMS.
 *
 * Building the PDF takes a second or two, and a download never paints the tab,
 * so a direct link leaves the customer staring at a blank tab. Navigations get
 * this page first; it requests the same URL with `download=1`, which returns
 * the file as an attachment while this page stays on screen.
 *
 * `fetch()` callers (the phone app's public estimate page) send neither
 * `Sec-Fetch-Dest: document` nor `Accept: text/html`, so they keep getting
 * the PDF bytes directly.
 */

export function wantsDownloadPage(req: Request, url: URL): boolean {
  if (req.method !== "GET" || url.searchParams.has("download")) return false;
  const dest = req.headers.get("sec-fetch-dest");
  if (dest) return dest === "document";
  return (req.headers.get("accept") || "").includes("text/html");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderPdfDownloadPage(url: URL): string {
  const params = new URLSearchParams(url.search);
  params.set("download", "1");
  const href = escapeHtml(`?${params.toString()}`);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Download PDF</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         background: #f5f7fa; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1f2937; }
  .card { background: #fff; border-radius: 16px; box-shadow: 0 4px 24px rgba(18, 52, 99, 0.08); padding: 32px 28px;
          max-width: 360px; width: calc(100% - 48px); text-align: center; }
  .spinner { width: 40px; height: 40px; margin: 0 auto 20px; border: 4px solid #dbe3ee; border-top-color: #123463;
             border-radius: 50%; animation: spin 0.8s linear infinite; }
  .done .spinner { display: none; }
  h1 { font-size: 20px; font-weight: 700; margin: 0 0 8px; }
  p { font-size: 14px; color: #6b7280; margin: 0 0 24px; line-height: 1.5; }
  a.button { display: inline-block; background: #123463; color: #fff; text-decoration: none; font-weight: 600;
             font-size: 14px; padding: 12px 24px; border-radius: 8px; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>
<div class="card" id="card">
  <div class="spinner"></div>
  <h1 id="title">Preparing your PDF…</h1>
  <p id="message">Your download will start in a moment.</p>
  <a class="button" id="download" href="${href}">Download PDF</a>
</div>
<script>
  window.location.href = document.getElementById("download").href;
  setTimeout(function () {
    document.getElementById("card").className = "card done";
    document.getElementById("title").textContent = "Your download has started";
    document.getElementById("message").textContent = "You can close this tab. If the file didn't download, tap the button below.";
  }, 3000);
</script>
</body>
</html>`;
}

export function pdfDownloadPageResponse(url: URL, headers: Record<string, string>): Response {
  return new Response(renderPdfDownloadPage(url), {
    status: 200,
    headers: {
      ...headers,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
