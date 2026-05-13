/**
 * 呼叫本機 tools/ptm_playwright_bridge.mjs（npm run ptm:bridge）取得與 timetree_month_export 相同的 events。
 * 會自動嘗試 localhost / 127.0.0.1，降低 Windows 上雙堆疊連線失敗的機率。
 */

function buildBridgeCandidates(primary) {
  const p = String(primary ?? "").trim().replace(/\/$/, "");
  const out = [];
  const add = (x) => {
    const t = String(x ?? "").trim().replace(/\/$/, "");
    if (t && !out.includes(t)) out.push(t);
  };
  add(p);
  try {
    const href = p.includes("://") ? p : `http://${p}`;
    const u = new URL(href);
    const alt =
      u.hostname === "localhost" ? "127.0.0.1" : u.hostname === "127.0.0.1" ? "localhost" : null;
    if (alt) {
      u.hostname = alt;
      add(u.toString().replace(/\/$/, ""));
    }
  } catch {
    // ignore
  }
  return out;
}

function httpsPageBlocksHttpBridge() {
  try {
    return typeof window !== "undefined" && window.location?.protocol === "https:";
  } catch {
    return false;
  }
}

export async function fetchEventsViaPlaywrightBridge({ baseUrl, calendarUrl, filterFromYmd, filterToYmd, signal }) {
  const bases = buildBridgeCandidates(baseUrl);
  if (!bases.length) throw new Error("Playwright 橋接位址是空的。");

  const body = JSON.stringify({ calendarUrl, filterFromYmd, filterToYmd });
  const attempts = [];

  for (const base of bases) {
    try {
      // Health check first: fail fast with clearer message if the service isn't running.
      try {
        const health = await fetch(`${base}/health`, {
          method: "GET",
          mode: "cors",
          credentials: "omit",
          headers: { Accept: "application/json" },
          signal,
        });
        if (!health.ok) throw new Error(`health HTTP ${health.status}`);
      } catch (e) {
        throw new Error(`橋接 health 檢查失敗：${String(e?.message ?? e)}`);
      }

      const res = await fetch(`${base}/timetree/fetch`, {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body,
        signal,
      });

      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`橋接回應不是 JSON（HTTP ${res.status}）：${text.slice(0, 240)}`);
      }

      if (!res.ok) {
        const err = typeof data?.error === "string" ? data.error : `HTTP ${res.status}`;
        throw new Error(err);
      }

      if (!Array.isArray(data.events)) {
        throw new Error("橋接回應格式錯誤：缺少 events 陣列。");
      }

      return {
        events: data.events,
        calendarName: typeof data?.calendarName === "string" ? data.calendarName : "",
      };
    } catch (e) {
      attempts.push(`${base} → ${String(e?.message ?? e)}`);
    }
  }

  const httpsHint = httpsPageBlocksHttpBridge()
    ? "\n偵測到你用 **https** 開主頁：瀏覽器會擋住對 **http://** 橋接的請求。請改用 **http://** 開 SPA（例如 http://127.0.0.1:8080）。"
    : "";

  throw new Error(
    [
      "無法連到 Playwright 本機橋接（已依序嘗試）：",
      bases.join(" → "),
      "",
      "請確認：① 在專案 tools 資料夾已執行 npm run ptm:bridge（或 npm run ptm:dev）且終端機有「listening」；② 防火牆未擋本機連線；③ 主頁與橋接皆為 http（勿混用 https 主頁 + http 橋接）。",
      httpsHint,
      "",
      `連線細節：${attempts.join(" | ")}`,
    ].join("\n")
  );
}
