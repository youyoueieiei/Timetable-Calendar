/**
 * 本機 CORS 轉發：讓純前端的 SPA 在開發時能向 TimeTree 的 public_events 發 GET。
 * 只允許 timetreeapp.com，避免變成任意開放代理。
 *
 * 啟動：npm run ptm:proxy
 * SPA 內 CORS Proxy 欄位填：http://localhost:3847/proxy?url=
 * （程式會在後面接上 encodeURIComponent(目標 API URL)）
 */
import http from "http";
import { URL as NodeURL } from "url";

const PORT = Number(process.env.PTM_PROXY_PORT || 3847) || 3847;
const ALLOWED_HOSTNAMES = new Set(["timetreeapp.com", "www.timetreeapp.com"]);

function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Accept, Content-Type",
    ...extra,
  };
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }

  if (req.method !== "GET") {
    res.writeHead(405, corsHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Method Not Allowed");
    return;
  }

  let pathname;
  try {
    pathname = new NodeURL(req.url || "/", `http://${req.headers.host || "localhost"}`).pathname;
  } catch {
    pathname = "";
  }

  if (pathname !== "/proxy") {
    res.writeHead(404, corsHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end('Use GET /proxy?url=<encoded-target-url>   Example: http://localhost:' + PORT + "/proxy?url=");
    return;
  }

  const reqUrl = new NodeURL(req.url || "/", `http://127.0.0.1`);
  const rawTarget = reqUrl.searchParams.get("url");
  if (!rawTarget) {
    res.writeHead(400, corsHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Missing query param: url");
    return;
  }

  let targetUrl;
  try {
    targetUrl = new NodeURL(rawTarget);
  } catch {
    res.writeHead(400, corsHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Invalid url parameter");
    return;
  }

  if (!ALLOWED_HOSTNAMES.has(targetUrl.hostname)) {
    res.writeHead(403, corsHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end("Forbidden: only timetreeapp.com is allowed");
    return;
  }

  try {
    const upstream = await fetch(targetUrl.toString(), {
      redirect: "follow",
      headers: {
        Accept: "application/json",
        "User-Agent": "PTM-local-cors-proxy/1.0",
      },
    });

    const buf = Buffer.from(await upstream.arrayBuffer());
    const ct = upstream.headers.get("content-type") || "application/json";

    res.writeHead(
      upstream.status,
      corsHeaders({
        "Content-Type": ct,
        "Content-Length": buf.length,
      })
    );
    res.end(buf);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    res.writeHead(502, corsHeaders({ "Content-Type": "text/plain; charset=utf-8" }));
    res.end(`Upstream fetch failed: ${msg}`);
  }
});

// 勿只綁 127.0.0.1：Windows 上 `localhost` 常走 IPv6(::1)，會連不到代理而 Failed to fetch
server.listen(PORT, () => {
  console.log(`PTM CORS proxy: http://127.0.0.1:${PORT}/proxy?url=`);
  console.log(`PTM CORS proxy: http://localhost:${PORT}/proxy?url=`);
  console.log(`In the SPA, set CORS Proxy to: http://localhost:${PORT}/proxy?url=`);
});
