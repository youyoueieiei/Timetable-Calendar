/**
 * 單埠開發伺服器：同時提供 SPA 靜態檔與 POST /timetree/fetch（與頁面同源，避免跨埠 Failed to fetch）。
 *
 * 在 tools/ 執行：npm run ptm:dev
 * 瀏覽器開：http://127.0.0.1:8080/
 * SPA「Playwright 橋接」填：http://127.0.0.1:8080（與網址相同主機與埠）
 *
 * 環境變數：PTM_DEV_PORT（預設 8080）
 */
import http from "http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { corsHeaders, handleTimetreeFetchPostBody } from "./timetree_bridge_core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOC_ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.PTM_DEV_PORT || 8080) || 8080;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function resolveStaticPath(urlPathname) {
  const rel = (urlPathname === "/" ? "/index.html" : urlPathname).replace(/^\//, "");
  if (rel.includes("..") || path.isAbsolute(rel)) return null;
  const candidate = path.resolve(DOC_ROOT, rel);
  if (!candidate.startsWith(DOC_ROOT)) return null;
  return candidate;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);

  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, corsHeaders({ "Content-Type": "application/json; charset=utf-8" }));
    res.end(JSON.stringify({ ok: true, service: "ptm_dev_server" }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/timetree/fetch") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyStr = Buffer.concat(chunks).toString("utf8");
    try {
      const json = await handleTimetreeFetchPostBody(bodyStr);
      res.writeHead(200, corsHeaders({ "Content-Type": "application/json; charset=utf-8" }));
      res.end(json);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      res.writeHead(400, corsHeaders({ "Content-Type": "application/json; charset=utf-8" }));
      res.end(JSON.stringify({ ok: false, error: msg }));
    }
    return;
  }

  if (req.method === "GET") {
    let filePath = resolveStaticPath(url.pathname);
    if (!filePath || !fs.existsSync(filePath)) {
      filePath = path.join(DOC_ROOT, "index.html");
    } else if (fs.statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, "index.html");
    }
    const ext = path.extname(filePath);
    const ct = MIME[ext] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": ct });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  res.writeHead(405, corsHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
  res.end("Method not allowed");
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`PTM dev server (SPA + bridge same port): http://127.0.0.1:${PORT}/`);
  console.log(`Set SPA「Playwright 橋接」to: http://127.0.0.1:${PORT}`);
});
