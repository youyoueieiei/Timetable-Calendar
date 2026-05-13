/**
 * 本機 Playwright 橋接（獨立埠，預設 3848）。
 * 啟動：npm run ptm:bridge
 */
import http from "http";
import { corsHeaders, handleTimetreeFetchPostBody } from "./timetree_bridge_core.mjs";

const PORT = Number(process.env.PTM_BRIDGE_PORT || 3848) || 3848;

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }

  if (req.method === "GET" && req.url?.startsWith("/health")) {
    res.writeHead(200, corsHeaders({ "Content-Type": "application/json; charset=utf-8" }));
    res.end(JSON.stringify({ ok: true, service: "ptm_playwright_bridge" }));
    return;
  }

  if (req.method !== "POST" || !req.url?.startsWith("/timetree/fetch")) {
    res.writeHead(404, corsHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Not found. GET /health or POST /timetree/fetch");
    return;
  }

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
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`PTM Playwright bridge listening on 0.0.0.0:${PORT}`);
  console.log(`  GET  http://127.0.0.1:${PORT}/health`);
  console.log(`  POST http://127.0.0.1:${PORT}/timetree/fetch`);
  console.log(`SPA「Playwright 橋接」建議填: http://127.0.0.1:${PORT}`);
});
